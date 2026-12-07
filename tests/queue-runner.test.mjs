// Drives js/queue-runner.js with in-memory fakes for IndexedDB and Drive to
// prove the queue never double-uploads and never needs a sign-in prompt.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createQueueRunner } from '../js/queue-runner.js';
import { STATES, createQueueItem } from '../lib/queue.js';
import { formatFileName } from '../lib/metadata.js';

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';

function item(captureID, capturedAt = '2026-11-30T12:00:00Z') {
  return createQueueItem({
    captureID,
    blob: { size: 10 },
    mimeType: 'image/jpeg',
    name: formatFileName(new Date(2026, 10, 30, 12, 0, 0), captureID),
    card: 'card-b',
    note: 'lunch',
    capturedAt,
  });
}

function memoryStore(items = []) {
  const m = new Map(items.map((i) => [i.captureID, structuredClone(i)]));
  return {
    m,
    getAll: async () => [...m.values()].map((v) => structuredClone(v)),
    get: async (id) => (m.has(id) ? structuredClone(m.get(id)) : undefined),
    put: async (v) => void m.set(v.captureID, structuredClone(v)),
    remove: async (id) => void m.delete(id),
  };
}

class FakeError extends Error {
  constructor(status, { networkError = false, reason = null } = {}) {
    super(networkError ? 'Network error' : `HTTP ${status}`);
    this.status = status;
    this.networkError = networkError;
    this.reason = reason;
  }
}

/** Fake Drive: files keyed by captureID; scripted failures per upload call. */
function fakeDrive({ uploadFailures = [], loseResponses = 0, delayMs = 0 } = {}) {
  const files = new Map();
  const calls = { upload: 0, find: 0, folder: 0, forget: 0 };
  return {
    files,
    calls,
    async findByCaptureID(token, id) {
      calls.find++;
      return files.get(id) || null;
    },
    async ensureInboxFolder() {
      calls.folder++;
      return 'folder-1';
    },
    forgetInboxFolder() {
      calls.forget++;
    },
    async uploadFile(token, metadata, blob, mimeType) {
      calls.upload++;
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const fail = uploadFailures.shift();
      if (fail) throw fail;
      const id = metadata.appProperties.jarvisCaptureID;
      const file = { id: `file-${files.size + 1}`, name: metadata.name, appProperties: metadata.appProperties, mimeType };
      files.set(id, file);
      if (loseResponses > 0) {
        loseResponses--;
        throw new FakeError(0, { networkError: true }); // server stored it, client never heard back
      }
      return file;
    },
  };
}

function setup({ items = [item(ID1)], drive = fakeDrive(), token = 'tok', online = true } = {}) {
  const store = memoryStore(items);
  let clock = 1_000_000;
  const state = { token, authRequired: 0, uploaded: [] };
  const runner = createQueueRunner({
    store,
    drive,
    getToken: () => state.token,
    onAuthRequired: () => {
      state.authRequired++;
      state.token = null;
    },
    isOnline: () => online,
    onUploaded: (it, file) => state.uploaded.push([it.captureID, file && file.id]),
    now: () => clock,
  });
  return { store, drive, runner, state, advance: (ms) => (clock += ms) };
}

describe('queue runner', () => {
  test('uploads a queued item once and removes it from the store', async () => {
    const t = setup();
    const r = await t.runner.run();
    assert.equal(r.uploaded, 1);
    assert.equal(t.drive.calls.upload, 1);
    assert.equal(t.store.m.size, 0);
    assert.deepEqual(t.state.uploaded, [[ID1, 'file-1']]);
    const md = t.drive.files.get(ID1);
    assert.equal(md.appProperties.jarvisCard, 'card-b');
  });

  test('lost response: retry finds the file by captureID instead of uploading again', async () => {
    const t = setup({ drive: fakeDrive({ loseResponses: 1 }) });
    await t.runner.run();
    assert.equal(t.drive.calls.upload, 1);
    const after = t.store.m.get(ID1);
    assert.equal(after.state, STATES.QUEUED);
    assert.equal(after.attempts, 1);
    // not due yet: nothing happens
    await t.runner.run();
    assert.equal(t.drive.calls.upload, 1);
    t.advance(5_000);
    await t.runner.run();
    assert.equal(t.drive.calls.upload, 1, 'no second upload');
    assert.equal(t.drive.files.size, 1);
    assert.equal(t.store.m.size, 0);
    assert.deepEqual(t.state.uploaded, [[ID1, 'file-1']]);
  });

  test('item interrupted mid-upload (state uploading) is recovered and deduped', async () => {
    const stuck = { ...item(ID1), state: STATES.UPLOADING };
    const drive = fakeDrive();
    drive.files.set(ID1, { id: 'already-there' });
    const t = setup({ items: [stuck], drive });
    await t.runner.run();
    assert.equal(drive.calls.upload, 0);
    assert.equal(t.store.m.size, 0);
    assert.deepEqual(t.state.uploaded, [[ID1, 'already-there']]);
  });

  test('concurrent run() calls never upload the same item twice', async () => {
    const t = setup({ items: [item(ID1), item(ID2, '2026-11-30T12:00:01Z')], drive: fakeDrive({ delayMs: 5 }) });
    const results = await Promise.all([t.runner.run(), t.runner.run(), t.runner.run()]);
    assert.equal(t.drive.calls.upload, 2);
    assert.equal(t.drive.files.size, 2);
    assert.equal(results.filter((r) => r.coalesced).length, 2);
    assert.equal(t.store.m.size, 0);
  });

  test('no token: nothing is uploaded and nothing asks for sign-in', async () => {
    const t = setup({ token: null });
    await t.runner.run();
    assert.equal(t.drive.calls.upload, 0);
    assert.equal(t.drive.calls.find, 0);
    assert.equal(t.state.authRequired, 0);
    assert.equal(t.store.m.get(ID1).state, STATES.QUEUED);
  });

  test('401 clears the token, does not count an attempt, stops the pass', async () => {
    const drive = fakeDrive({ uploadFailures: [new FakeError(401)] });
    const t = setup({ items: [item(ID1), item(ID2, '2026-11-30T12:00:01Z')], drive });
    await t.runner.run();
    assert.equal(t.state.authRequired, 1);
    assert.equal(drive.calls.upload, 1, 'second item not attempted after 401');
    const a = t.store.m.get(ID1);
    assert.equal(a.state, STATES.QUEUED);
    assert.equal(a.attempts, 0);
    assert.equal(a.needsAuth, true);
    // after the user signs in again it goes through
    t.state.token = 'tok2';
    await t.runner.run();
    assert.equal(t.store.m.size, 0);
  });

  test('offline: no requests, items stay queued', async () => {
    const t = setup({ online: false });
    await t.runner.run();
    assert.equal(t.drive.calls.find + t.drive.calls.upload, 0);
    assert.equal(t.store.m.get(ID1).state, STATES.QUEUED);
  });

  test('network error stops the pass so other items keep their attempts', async () => {
    const drive = fakeDrive({ uploadFailures: [new FakeError(0, { networkError: true })] });
    const t = setup({ items: [item(ID1), item(ID2, '2026-11-30T12:00:01Z')], drive });
    await t.runner.run();
    assert.equal(t.store.m.get(ID1).attempts, 1);
    assert.equal(t.store.m.get(ID2).attempts, 0);
    assert.equal(t.runner.lastNetworkErrorAt(), 1_000_000);
  });

  test('404 on upload forgets the cached folder and retries later', async () => {
    const drive = fakeDrive({ uploadFailures: [new FakeError(404)] });
    const t = setup({ drive });
    await t.runner.run();
    assert.equal(drive.calls.forget, 1);
    assert.equal(t.store.m.get(ID1).state, STATES.QUEUED);
    t.advance(5_000);
    await t.runner.run();
    assert.equal(t.store.m.size, 0);
  });

  test('8 transient failures -> failed; failed items are not retried automatically', async () => {
    const drive = fakeDrive({ uploadFailures: Array.from({ length: 8 }, () => new FakeError(503)) });
    const t = setup({ drive });
    for (let i = 0; i < 8; i++) {
      await t.runner.run();
      t.advance(300_000);
    }
    const it = t.store.m.get(ID1);
    assert.equal(it.state, STATES.FAILED);
    assert.equal(it.attempts, 8);
    await t.runner.run();
    assert.equal(drive.calls.upload, 8);
  });

  test('permanent error (400) fails immediately', async () => {
    const drive = fakeDrive({ uploadFailures: [new FakeError(400)] });
    const t = setup({ drive });
    await t.runner.run();
    assert.equal(t.store.m.get(ID1).state, STATES.FAILED);
  });

  test('item discarded while a pass is running is skipped', async () => {
    const t = setup({ items: [item(ID1), item(ID2, '2026-11-30T12:00:01Z')] });
    const origGet = t.store.get;
    t.store.get = async (id) => {
      if (id === ID2) t.store.m.delete(ID2); // user tapped Discard
      return origGet(id);
    };
    await t.runner.run();
    assert.equal(t.drive.calls.upload, 1);
    assert.equal(t.drive.files.has(ID2), false);
  });
});
