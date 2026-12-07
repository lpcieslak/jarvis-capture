// Drains the upload queue. All I/O is injected (store, drive, token, lock), so
// this file has no browser globals and is tested under Node
// (tests/queue-runner.test.mjs).
//
// No-double-upload guarantees:
//  1. One drain at a time per page (`running` flag + rerun), and across tabs via
//     the injected lock (Web Locks in the browser).
//  2. An item keeps one captureID for life. Before every upload we ask Drive for
//     a file with that jarvisCaptureID; if one exists we mark the item uploaded
//     instead of uploading again (covers "upload succeeded but the response was
//     lost" and "app killed mid-upload").
//  3. An item leaves the store only after Drive confirmed the file.
//
// Auth: the runner never asks for a token interactively. No token -> it stops
// and waits; a 401 -> onAuthRequired() (which just clears the token so the UI
// shows a Sign in button).

import { STATES, applyUploadResult, beginUpload, isDue, recoverInterrupted } from '../lib/queue.js';
import { buildFileMetadata } from '../lib/metadata.js';

function outcomeFromError(e) {
  return {
    ok: false,
    status: (e && Number.isFinite(e.status) && e.status) || 0,
    reason: (e && e.reason) || null,
    networkError: !!(e && e.networkError),
    message: (e && e.message) || 'Upload failed',
  };
}

export function createQueueRunner({
  store, // { getAll(), get(id), put(item), remove(id) }
  drive, // { findByCaptureID(token, id), ensureInboxFolder(token), uploadFile(token, md, blob, mime), forgetInboxFolder() }
  getToken, // () => valid access token or null; must never prompt
  onAuthRequired = () => {},
  isOnline = () => true,
  onUploaded = () => {}, // (item, file)
  onChange = () => {},
  withLock = (fn) => fn(),
  now = () => Date.now(),
}) {
  let running = false;
  let rerun = false;
  let lastNetworkErrorAt = 0;

  async function uploadOne(token, item) {
    const existing = await drive.findByCaptureID(token, item.captureID);
    if (existing) return existing; // already on Drive: never upload twice
    const folderId = await drive.ensureInboxFolder(token);
    const metadata = buildFileMetadata({ ...item, folderId });
    try {
      return await drive.uploadFile(token, metadata, item.blob, item.mimeType);
    } catch (e) {
      // Cached folder vanished: forget it so the next attempt re-finds/creates it.
      if (e && e.status === 404) drive.forgetInboxFolder();
      throw e;
    }
  }

  async function drainOnce() {
    // We hold the queue lock, so anything still 'uploading' was interrupted.
    for (const it of await store.getAll()) {
      if (it.state === STATES.UPLOADING) await store.put(recoverInterrupted(it));
    }
    if (!isOnline()) return { uploaded: 0 };
    const items = (await store.getAll()).sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)));
    let uploaded = 0;
    for (const snapshot of items) {
      if (!isDue(snapshot, now())) continue;
      const token = getToken();
      if (!token) break; // wait for a user-initiated sign-in
      // Re-read: the user may have discarded or changed it since the snapshot.
      const fresh = await store.get(snapshot.captureID);
      if (!fresh || !isDue(fresh, now())) continue;
      const item = beginUpload(fresh, now());
      await store.put(item);
      onChange();
      let file = null;
      let outcome;
      try {
        file = await uploadOne(token, item);
        outcome = { ok: true, fileId: file && file.id };
      } catch (e) {
        outcome = outcomeFromError(e);
      }
      const next = applyUploadResult(item, outcome, now());
      if (next.state === STATES.UPLOADED) {
        onUploaded(item, file);
        await store.remove(item.captureID);
        uploaded++;
      } else {
        await store.put(next);
      }
      onChange();
      if (!outcome.ok) {
        if (next.needsAuth) {
          onAuthRequired();
          break;
        }
        if (outcome.networkError) {
          lastNetworkErrorAt = now();
          break; // don't burn attempts on the rest while the network is down
        }
      }
    }
    return { uploaded };
  }

  /** Uploads every due item. Concurrent calls coalesce into one extra pass. */
  async function run() {
    if (running) {
      rerun = true;
      return { uploaded: 0, coalesced: true };
    }
    running = true;
    let uploaded = 0;
    try {
      do {
        rerun = false;
        const r = await withLock(drainOnce);
        uploaded += (r && r.uploaded) || 0;
      } while (rerun);
    } finally {
      running = false;
    }
    return { uploaded };
  }

  return {
    run,
    isRunning: () => running,
    lastNetworkErrorAt: () => lastNetworkErrorAt,
  };
}
