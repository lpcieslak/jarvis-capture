import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKOFF_CAP_MS,
  MAX_ATTEMPTS,
  STATES,
  applyUploadResult,
  backoffDelayMs,
  beginUpload,
  classifyFailure,
  createQueueItem,
  isDue,
  nextDueIn,
  pendingCount,
  pushUploadedRecord,
  recoverInterrupted,
  retryItem,
  shouldRetry,
} from '../lib/queue.js';

const base = () =>
  createQueueItem({
    captureID: '3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f',
    blob: {},
    mimeType: 'image/jpeg',
    name: 'receipt-20261130-120000-3f2a9c.jpg',
    card: null,
    note: '',
    capturedAt: '2026-11-30T12:00:00Z',
  });

describe('classifyFailure', () => {
  test('401 is auth', () => assert.equal(classifyFailure({ status: 401 }), 'auth'));
  test('403 rate limits are transient', () => {
    assert.equal(classifyFailure({ status: 403, reason: 'userRateLimitExceeded' }), 'transient');
    assert.equal(classifyFailure({ status: 403, reason: 'rateLimitExceeded' }), 'transient');
  });
  test('403 missing scope is auth', () => {
    assert.equal(classifyFailure({ status: 403, reason: 'insufficientPermissions' }), 'auth');
  });
  test('other 403s are permanent', () => {
    assert.equal(classifyFailure({ status: 403 }), 'permanent');
    assert.equal(classifyFailure({ status: 403, reason: 'storageQuotaExceeded' }), 'permanent');
  });
  test('429 / 408 / 5xx are transient', () => {
    for (const status of [408, 429, 500, 502, 503, 504]) assert.equal(classifyFailure({ status }), 'transient', String(status));
  });
  test('404 is transient (stale cached folder id is re-found)', () => assert.equal(classifyFailure({ status: 404 }), 'transient'));
  test('400 / 413 are permanent', () => {
    assert.equal(classifyFailure({ status: 400 }), 'permanent');
    assert.equal(classifyFailure({ status: 413 }), 'permanent');
  });
  test('network errors are transient', () => {
    assert.equal(classifyFailure({ networkError: true }), 'transient');
    assert.equal(classifyFailure({ status: 0 }), 'transient');
    assert.equal(classifyFailure(), 'transient');
  });
});

describe('backoff', () => {
  test('grows exponentially from 5 s', () => {
    assert.equal(backoffDelayMs(0), 0);
    assert.equal(backoffDelayMs(1), 5_000);
    assert.equal(backoffDelayMs(2), 10_000);
    assert.equal(backoffDelayMs(3), 20_000);
    assert.equal(backoffDelayMs(6), 160_000);
  });
  test('caps at 5 minutes', () => {
    assert.equal(backoffDelayMs(7), BACKOFF_CAP_MS);
    assert.equal(backoffDelayMs(8), 300_000);
    assert.equal(backoffDelayMs(1000), 300_000);
  });
  test('monotonic non-decreasing', () => {
    let prev = 0;
    for (let i = 0; i < 20; i++) {
      const d = backoffDelayMs(i);
      assert.ok(d >= prev);
      prev = d;
    }
  });
  test('odd inputs', () => {
    assert.equal(backoffDelayMs(-1), 0);
    assert.equal(backoffDelayMs(NaN), 0);
    assert.equal(backoffDelayMs(Infinity), 300_000);
  });
});

describe('state transitions', () => {
  const now = 1_000_000;

  test('new item is queued and due immediately', () => {
    const it = base();
    assert.equal(it.state, STATES.QUEUED);
    assert.equal(it.attempts, 0);
    assert.equal(isDue(it, now), true);
  });

  test('success -> uploaded', () => {
    const next = applyUploadResult(beginUpload(base(), now), { ok: true, fileId: 'f1' }, now);
    assert.equal(next.state, STATES.UPLOADED);
    assert.equal(next.fileId, 'f1');
    assert.equal(next.lastError, null);
  });

  test('transient failure -> queued with backoff and attempts+1', () => {
    const next = applyUploadResult(beginUpload(base(), now), { ok: false, status: 503 }, now);
    assert.equal(next.state, STATES.QUEUED);
    assert.equal(next.attempts, 1);
    assert.equal(next.nextAttemptAt, now + 5_000);
    assert.equal(isDue(next, now), false);
    assert.equal(isDue(next, now + 5_000), true);
    assert.equal(next.lastError, 'HTTP 503');
  });

  test('401 does not count as an attempt and flags needsAuth', () => {
    const item = { ...base(), attempts: 3 };
    const next = applyUploadResult(beginUpload(item, now), { ok: false, status: 401 }, now);
    assert.equal(next.state, STATES.QUEUED);
    assert.equal(next.attempts, 3);
    assert.equal(next.needsAuth, true);
    assert.equal(next.nextAttemptAt, 0);
  });

  test('permanent failure -> failed immediately', () => {
    const next = applyUploadResult(beginUpload(base(), now), { ok: false, status: 400, message: 'Bad metadata' }, now);
    assert.equal(next.state, STATES.FAILED);
    assert.equal(next.lastError, 'Bad metadata');
  });

  test('8th transient failure -> failed', () => {
    let it = base();
    let t = now;
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      it = applyUploadResult(beginUpload(it, t), { ok: false, networkError: true }, t);
      t = it.nextAttemptAt ?? t;
      if (i < MAX_ATTEMPTS) {
        assert.equal(it.state, STATES.QUEUED, `attempt ${i}`);
        assert.equal(it.attempts, i);
      }
    }
    assert.equal(it.state, STATES.FAILED);
    assert.equal(it.attempts, MAX_ATTEMPTS);
    assert.equal(it.lastError, 'Network error');
    assert.equal(shouldRetry(MAX_ATTEMPTS - 1), true);
    assert.equal(shouldRetry(MAX_ATTEMPTS), false);
  });

  test('retry resets a failed item', () => {
    const failed = { ...base(), state: STATES.FAILED, attempts: 8, lastError: 'x', nextAttemptAt: null };
    const r = retryItem(failed);
    assert.equal(r.state, STATES.QUEUED);
    assert.equal(r.attempts, 0);
    assert.equal(isDue(r, now), true);
  });

  test('interrupted upload goes back to queued, keeps captureID and attempts', () => {
    const uploading = beginUpload({ ...base(), attempts: 2 }, now);
    assert.equal(uploading.state, STATES.UPLOADING);
    assert.equal(isDue(uploading, now), false, 'an uploading item is never picked again');
    const rec = recoverInterrupted(uploading);
    assert.equal(rec.state, STATES.QUEUED);
    assert.equal(rec.attempts, 2);
    assert.equal(rec.captureID, uploading.captureID);
    const failed = { ...base(), state: STATES.FAILED };
    assert.equal(recoverInterrupted(failed), failed);
  });

  test('transitions never mutate the input', () => {
    const it = Object.freeze(base());
    applyUploadResult(it, { ok: false, status: 500 }, now);
    beginUpload(it, now);
    retryItem(it);
  });

  test('failed and uploaded items are never due', () => {
    assert.equal(isDue({ ...base(), state: STATES.FAILED }, now), false);
    assert.equal(isDue({ ...base(), state: STATES.UPLOADED }, now), false);
  });
});

describe('queue helpers', () => {
  test('nextDueIn', () => {
    const now = 100;
    assert.equal(nextDueIn([], now), null);
    assert.equal(nextDueIn([{ ...base(), state: STATES.FAILED }], now), null);
    assert.equal(nextDueIn([{ ...base(), nextAttemptAt: 50 }], now), 0);
    assert.equal(nextDueIn([{ ...base(), nextAttemptAt: 600 }, { ...base(), nextAttemptAt: 300 }], now), 200);
  });

  test('pendingCount counts queued + uploading only', () => {
    const items = [
      { state: STATES.QUEUED },
      { state: STATES.UPLOADING },
      { state: STATES.FAILED },
      { state: STATES.UPLOADED },
    ];
    assert.equal(pendingCount(items), 2);
  });

  test('pushUploadedRecord keeps last 20, newest first, deduped', () => {
    let list = [];
    for (let i = 0; i < 25; i++) list = pushUploadedRecord(list, { captureID: `id${i}` });
    assert.equal(list.length, 20);
    assert.equal(list[0].captureID, 'id24');
    assert.equal(list[19].captureID, 'id5');
    list = pushUploadedRecord(list, { captureID: 'id10', again: true });
    assert.equal(list.length, 20);
    assert.equal(list[0].again, true);
    assert.equal(list.filter((r) => r.captureID === 'id10').length, 1);
    assert.deepEqual(pushUploadedRecord(null, { captureID: 'a' }), [{ captureID: 'a' }]);
  });
});
