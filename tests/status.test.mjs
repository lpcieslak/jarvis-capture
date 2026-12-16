import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { LABELS, localStatus, noteSnippet, remoteStatus, showsUploadedHistory } from '../lib/status.js';
import { STATES } from '../lib/queue.js';

describe('remoteStatus (from Drive appProperties)', () => {
  test('no jarvisStatus -> waiting for Jarvis', () => {
    assert.deepEqual(remoteStatus({ jarvisSource: 'mobile' }), { label: 'Uploaded — waiting for Jarvis', tone: 'pending' });
    assert.equal(remoteStatus({}).label, LABELS.waiting);
    assert.equal(remoteStatus(undefined).label, LABELS.waiting);
    assert.equal(remoteStatus(null).label, LABELS.waiting);
    assert.equal(remoteStatus({ jarvisStatus: '' }).label, LABELS.waiting);
  });

  test('processing', () => {
    assert.deepEqual(remoteStatus({ jarvisStatus: 'processing' }), { label: 'Jarvis is reading it…', tone: 'working' });
  });

  test('read with summary', () => {
    assert.deepEqual(remoteStatus({ jarvisStatus: 'read', jarvisSummary: 'Starbucks · USD 5.40' }), {
      label: 'Read: Starbucks · USD 5.40',
      tone: 'done',
    });
  });

  test('read with missing or blank summary', () => {
    assert.equal(remoteStatus({ jarvisStatus: 'read' }).label, 'Read');
    assert.equal(remoteStatus({ jarvisStatus: 'read', jarvisSummary: '   ' }).label, 'Read');
  });

  test('failed', () => {
    assert.deepEqual(remoteStatus({ jarvisStatus: 'failed', jarvisSummary: 'ignored' }), {
      label: "Jarvis couldn't read it",
      tone: 'error',
    });
  });

  test('case/whitespace tolerant', () => {
    assert.equal(remoteStatus({ jarvisStatus: ' READ ', jarvisSummary: 'X' }).label, 'Read: X');
  });

  test('unknown status values fall back to waiting', () => {
    assert.equal(remoteStatus({ jarvisStatus: 'archived' }).label, LABELS.waiting);
    assert.equal(remoteStatus({ jarvisStatus: 42 }).label, LABELS.waiting);
  });
});

describe('localStatus (queue items)', () => {
  test('per state', () => {
    assert.equal(localStatus({ state: STATES.UPLOADING }).label, 'Uploading…');
    assert.equal(localStatus({ state: STATES.FAILED }).label, 'Upload failed');
    assert.equal(localStatus({ state: STATES.FAILED, lastError: 'HTTP 400' }).label, 'Upload failed: HTTP 400');
    assert.equal(localStatus({ state: STATES.FAILED }).tone, 'error');
    assert.equal(localStatus({ state: STATES.UPLOADED }).label, LABELS.waiting);
    assert.equal(localStatus({ state: STATES.QUEUED, attempts: 0 }).label, 'Waiting to upload');
    assert.equal(localStatus({ state: STATES.QUEUED, attempts: 2 }).label, 'Waiting to retry (attempt 3)');
  });

  test('queued explains what it is waiting for', () => {
    const q = { state: STATES.QUEUED, attempts: 0 };
    assert.match(localStatus(q, { configured: false }).label, /not set up/);
    assert.match(localStatus(q, { online: false }).label, /network/);
    assert.match(localStatus(q, { signedIn: false }).label, /sign in/);
    assert.match(localStatus({ ...q, needsAuth: true }, { signedIn: true }).label, /sign in/);
  });
});

describe('noteSnippet', () => {
  test('collapses whitespace and truncates with ellipsis', () => {
    assert.equal(noteSnippet('  a\n\n b  '), 'a b');
    assert.equal(noteSnippet('x'.repeat(80)), 'x'.repeat(80));
    assert.equal(noteSnippet('x'.repeat(81)), `${'x'.repeat(79)}…`);
    assert.equal(noteSnippet('😀'.repeat(100), 10), `${'😀'.repeat(9)}…`);
    assert.equal(noteSnippet(undefined), '');
  });
});

describe('showsUploadedHistory (Recent list while signed out)', () => {
  test('hidden when configured but signed out or expired', () => {
    assert.equal(showsUploadedHistory({ signedIn: false, configured: true }), false);
    assert.equal(showsUploadedHistory({}), false);
  });
  test('shown when signed in', () => {
    assert.equal(showsUploadedHistory({ signedIn: true, configured: true }), true);
  });
  test('shown when not configured (nothing can be on Drive)', () => {
    assert.equal(showsUploadedHistory({ signedIn: false, configured: false }), true);
  });
});
