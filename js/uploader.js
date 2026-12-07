// Offline upload queue for the page: wires js/queue-runner.js (the drain logic
// and its no-double-upload guarantees) to IndexedDB, Drive, the session token,
// Web Locks and timers.

import * as store from './store.js';
import * as drive from './drive.js';
import * as auth from './auth.js';
import { createQueueRunner } from './queue-runner.js';
import {
  BACKOFF_BASE_MS,
  STATES,
  createQueueItem,
  nextDueIn,
  pushUploadedRecord,
  retryItem,
} from '../lib/queue.js';
import { buildFileMetadata, formatCapturedAt, formatFileName, normalizeNote, uuidV4FromBytes } from '../lib/metadata.js';

const UPLOADED_KEY = 'jarvisCapture.uploaded';
const LOCK_NAME = 'jarvis-capture-upload-queue';

let wakeTimer = null;
const listeners = new Set();

export function onQueueChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(detail = {}) {
  for (const fn of listeners) {
    try {
      fn(detail);
    } catch (e) {
      console.error(e);
    }
  }
}

export function newCaptureID() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return uuidV4FromBytes(crypto.getRandomValues(new Uint8Array(16)));
}

export function getUploadedRecords() {
  try {
    const list = JSON.parse(localStorage.getItem(UPLOADED_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function recordUploaded(item, file) {
  const record = {
    captureID: item.captureID,
    fileId: (file && file.id) || null,
    name: item.name,
    card: item.card || null,
    note: normalizeNote(item.note).slice(0, 120),
    capturedAt: item.capturedAt,
    uploadedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(UPLOADED_KEY, JSON.stringify(pushUploadedRecord(getUploadedRecords(), record, 20)));
  } catch {
    /* ignore */
  }
}

const runner = createQueueRunner({
  store,
  drive,
  getToken: () => auth.getValidToken(),
  onAuthRequired: () => auth.clearToken(), // UI then shows "Sign in to upload N pending"
  isOnline: () => navigator.onLine,
  onUploaded: recordUploaded,
  onChange: () => emit(),
  withLock: (fn) => (navigator.locks && navigator.locks.request ? navigator.locks.request(LOCK_NAME, fn) : fn()),
});

export async function getQueueItems() {
  const items = await store.getAll();
  return items.sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)));
}

/** Saves a capture to the queue (durably). Call processQueue() afterwards. */
export async function enqueueCapture({ blob, mimeType, card, note, capturedAt = new Date() }) {
  const captureID = newCaptureID();
  const item = createQueueItem({
    captureID,
    blob,
    mimeType,
    name: formatFileName(capturedAt, captureID, mimeType),
    card: card || null,
    note: normalizeNote(note),
    capturedAt: formatCapturedAt(capturedAt),
  });
  // Validate the Drive metadata now (throws on bad input) so a broken item never sits in the queue.
  buildFileMetadata({ ...item, folderId: null });
  await store.put(item);
  emit();
  return item;
}

export async function retry(captureID) {
  const item = await store.get(captureID);
  if (!item || item.state !== STATES.FAILED) return;
  await store.put(retryItem(item));
  emit();
  processQueue();
}

export async function discard(captureID) {
  const item = await store.get(captureID);
  if (!item || item.state === STATES.UPLOADING) return;
  await store.remove(captureID);
  emit();
}

async function scheduleWake() {
  clearTimeout(wakeTimer);
  wakeTimer = null;
  if (!auth.getValidToken()) return; // a user-initiated sign-in restarts processing
  if (!navigator.onLine) return; // the 'online' event restarts processing
  const now = Date.now();
  const due = nextDueIn(await store.getAll(), now);
  if (due === null) return;
  // After a network error, give the connection a moment instead of spinning.
  const floor = now - runner.lastNetworkErrorAt() < BACKOFF_BASE_MS ? BACKOFF_BASE_MS : 1000;
  wakeTimer = setTimeout(processQueue, Math.max(floor, due + 250));
}

/** Uploads every due item. Safe to call from any trigger, any number of times. */
export async function processQueue() {
  let result = null;
  try {
    result = await runner.run();
  } catch (e) {
    console.error('queue drain failed', e);
  }
  if (result && result.coalesced) return; // the running pass will finish the job
  emit({ uploaded: !!(result && result.uploaded) });
  scheduleWake().catch(() => {});
}
