// Drive REST v3 via fetch. Every function takes the access token explicitly
// and throws DriveError {status, reason, networkError} on failure, which
// lib/queue.js classifies (auth / transient / permanent).

import {
  CARDS_ORDER_BY,
  RECENT_ORDER_BY,
  RECENT_PAGE_SIZE,
  captureIDQuery,
  cardsFileQuery,
  inboxFolderMetadata,
  inboxFolderQuery,
  recentQuery,
} from '../lib/metadata.js';
import { buildMultipartRelated, makeBoundary } from '../lib/multipart.js';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_FIELDS = 'id,name,appProperties,createdTime';
const MULTIPART_URL = `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=${UPLOAD_FIELDS}`;
const RESUMABLE_URL = `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=${UPLOAD_FIELDS}`;
// Drive documents multipart uploads for files up to 5 MB; bigger ones (large
// PDFs) go through a single-request resumable upload instead.
const MULTIPART_MAX_BYTES = 5 * 1024 * 1024;

const FOLDER_CACHE_KEY = 'jarvisCapture.inboxFolderId';
let verifiedFolderId = null; // cached id confirmed to exist (not trashed) this page load

export class DriveError extends Error {
  constructor(message, { status = 0, reason = null, networkError = false } = {}) {
    super(message);
    this.name = 'DriveError';
    this.status = status;
    this.reason = reason;
    this.networkError = networkError;
  }
}

async function send(url, init) {
  try {
    return await fetch(url, init);
  } catch (e) {
    throw new DriveError('Network error', { networkError: true });
  }
}

async function failFromResponse(res) {
  let reason = null;
  let message = `HTTP ${res.status}`;
  try {
    const body = await res.json();
    const err = body && body.error;
    if (err) {
      reason = (err.errors && err.errors[0] && err.errors[0].reason) || err.status || null;
      if (err.message) message = err.message;
    }
  } catch {
    /* non-JSON error body */
  }
  return new DriveError(message, { status: res.status, reason });
}

async function request(token, url, { method = 'GET', headers = {}, body } = {}) {
  const res = await send(url, { method, headers: { ...headers, Authorization: `Bearer ${token}` }, body });
  if (!res.ok) throw await failFromResponse(res);
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

export async function listFiles(token, { q, fields, orderBy, pageSize }) {
  const params = new URLSearchParams({ q, spaces: 'drive' });
  if (fields) params.set('fields', fields);
  if (orderBy) params.set('orderBy', orderBy);
  if (pageSize) params.set('pageSize', String(pageSize));
  const data = await request(token, `${API}/files?${params.toString()}`);
  return (data && data.files) || [];
}

/** Existing (non-trashed) file for a captureID, or null. */
export async function findByCaptureID(token, captureID) {
  const files = await listFiles(token, {
    q: captureIDQuery(captureID),
    fields: 'files(id,name,createdTime,appProperties)',
    pageSize: 1,
  });
  return files[0] || null;
}

function readCachedFolderId() {
  try {
    return localStorage.getItem(FOLDER_CACHE_KEY);
  } catch {
    return null;
  }
}

function writeCachedFolderId(id) {
  try {
    if (id) localStorage.setItem(FOLDER_CACHE_KEY, id);
    else localStorage.removeItem(FOLDER_CACHE_KEY);
  } catch {
    /* ignore */
  }
}

/** Forget the cached inbox folder (call after a 404 on upload). */
export function forgetInboxFolder() {
  verifiedFolderId = null;
  writeCachedFolderId(null);
}

/** Id of "Jarvis Receipts Inbox": cached, else found by appProperties, else created in My Drive root. */
export async function ensureInboxFolder(token) {
  const cached = readCachedFolderId();
  if (cached && cached === verifiedFolderId) return cached;
  if (cached) {
    try {
      const f = await request(token, `${API}/files/${encodeURIComponent(cached)}?fields=id,trashed`);
      if (f && !f.trashed) {
        verifiedFolderId = cached;
        return cached;
      }
    } catch (e) {
      if (!(e instanceof DriveError) || e.status !== 404) throw e;
    }
    forgetInboxFolder();
  }
  // Oldest matching folder wins, so two devices racing to create it converge.
  const found = await listFiles(token, {
    q: inboxFolderQuery(),
    fields: 'files(id,name,createdTime)',
    orderBy: 'createdTime',
    pageSize: 10,
  });
  let id = found[0] && found[0].id;
  if (!id) {
    const created = await request(token, `${API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(inboxFolderMetadata()),
    });
    id = created.id;
  }
  writeCachedFolderId(id);
  verifiedFolderId = id;
  return id;
}

function randomHex(nBytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(nBytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function uploadMultipart(token, metadata, blob, mimeType) {
  const { contentType, parts } = buildMultipartRelated({
    metadata,
    media: blob,
    mediaType: mimeType,
    boundary: makeBoundary(randomHex(16)),
  });
  return request(token, MULTIPART_URL, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: new Blob(parts, { type: contentType }),
  });
}

async function uploadResumable(token, metadata, blob, mimeType) {
  const init = await send(RESUMABLE_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType,
      'X-Upload-Content-Length': String(blob.size),
    },
    body: JSON.stringify(metadata),
  });
  if (!init.ok) throw await failFromResponse(init);
  const sessionUrl = init.headers.get('Location');
  if (!sessionUrl) throw new DriveError('Upload session URL missing', { status: 0 });
  return request(token, sessionUrl, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: blob });
}

/** Creates the file. Returns {id, name, appProperties, createdTime}. */
export function uploadFile(token, metadata, blob, mimeType) {
  return blob.size > MULTIPART_MAX_BYTES
    ? uploadResumable(token, metadata, blob, mimeType)
    : uploadMultipart(token, metadata, blob, mimeType);
}

/** Text of Jarvis's cards file, or null when Jarvis hasn't written one yet. */
export async function readCardsFile(token) {
  const files = await listFiles(token, {
    q: cardsFileQuery(),
    fields: 'files(id)',
    orderBy: CARDS_ORDER_BY,
    pageSize: 1,
  });
  if (!files[0]) return null;
  const res = await send(`${API}/files/${encodeURIComponent(files[0].id)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw await failFromResponse(res);
  return res.text();
}

/** Last 20 mobile captures, wherever Jarvis has moved them. */
export function listRecent(token) {
  return listFiles(token, {
    q: recentQuery(),
    fields: 'files(id,name,createdTime,description,appProperties)',
    orderBy: RECENT_ORDER_BY,
    pageSize: RECENT_PAGE_SIZE,
  });
}
