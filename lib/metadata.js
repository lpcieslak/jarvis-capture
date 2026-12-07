// Drive file metadata for a capture: file name, appProperties (with Drive's
// 124-byte key+value limit), description (the user's note) and the Drive
// query strings the app uses. Pure: no DOM or browser globals, runs in Node.

export const APP_PROPERTY_MAX_BYTES = 124;
export const NOTE_MAX_CHARS = 500;

export const INBOX_FOLDER_NAME = 'Jarvis Receipts Inbox';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const JPEG_MIME = 'image/jpeg';
export const PDF_MIME = 'application/pdf';

export const KEYS = Object.freeze({
  inbox: 'jarvisInbox',
  source: 'jarvisSource',
  captureID: 'jarvisCaptureID',
  capturedAt: 'jarvisCapturedAt',
  card: 'jarvisCard',
  status: 'jarvisStatus',
  summary: 'jarvisSummary',
});

export const INBOX_MARKER_VALUE = 'receipts';
// The card list Jarvis keeps in the inbox folder (so card names are never in this code).
export const CARDS_MARKER_VALUE = 'cards';
export const CARDS_ORDER_BY = 'modifiedTime desc';
export const SOURCE_MOBILE = 'mobile';

export const RECENT_ORDER_BY = 'createdTime desc';
export const RECENT_PAGE_SIZE = 20;

const encoder = new TextEncoder();

/** Number of bytes `str` takes in UTF-8. */
export function utf8ByteLength(str) {
  return encoder.encode(String(str)).length;
}

/**
 * Longest prefix of `str` that fits in `maxBytes` UTF-8 bytes, cut on a code
 * point boundary (never splits a surrogate pair / multi-byte sequence).
 */
export function truncateUtf8(str, maxBytes) {
  const s = String(str);
  if (!(maxBytes > 0)) return '';
  if (utf8ByteLength(s) <= maxBytes) return s;
  let out = '';
  let used = 0;
  for (const cp of s) {
    const b = utf8ByteLength(cp);
    if (used + b > maxBytes) break;
    out += cp;
    used += b;
  }
  return out;
}

/** True when key+value fit Drive's per-pair appProperties limit. */
export function appPropertyFits(key, value) {
  return utf8ByteLength(key) + utf8ByteLength(value) <= APP_PROPERTY_MAX_BYTES;
}

/**
 * Returns `value` truncated so that key+value is at most 124 UTF-8 bytes.
 * Throws if the key alone leaves no room for a value.
 */
export function fitAppProperty(key, value) {
  if (typeof key !== 'string' || key.length === 0) {
    throw new TypeError('appProperty key must be a non-empty string');
  }
  const room = APP_PROPERTY_MAX_BYTES - utf8ByteLength(key);
  if (room < 1) throw new RangeError(`appProperty key too long: ${key}`);
  return truncateUtf8(value == null ? '' : String(value), room);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUUID(s) {
  return typeof s === 'string' && UUID_RE.test(s);
}

/** Formats 16 random bytes as an RFC 4122 version 4 UUID (lowercase). */
export function uuidV4FromBytes(bytes) {
  if (!bytes || bytes.length !== 16) throw new RangeError('need exactly 16 bytes');
  const b = Uint8Array.from(bytes);
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 6-char id used in the file name, derived from (and stable with) the captureID. */
export function shortIdFromCaptureID(captureID) {
  if (!isValidUUID(captureID)) throw new TypeError('captureID must be a UUID');
  return captureID.replace(/-/g, '').slice(0, 6).toLowerCase();
}

function toValidDate(d) {
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) throw new RangeError('invalid date');
  return date;
}

/** ISO 8601 UTC with seconds precision, e.g. 2026-11-30T14:03:05Z. */
export function formatCapturedAt(d) {
  return toValidDate(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const pad2 = (n) => String(n).padStart(2, '0');

/** `receipt-YYYYMMDD-HHMMSS-<6 char id>.jpg` (or .pdf), in LOCAL time. */
export function formatFileName(date, captureID, mimeType = JPEG_MIME) {
  const d = toValidDate(date);
  const ymd = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  const hms = `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  const ext = mimeType === PDF_MIME ? 'pdf' : 'jpg';
  return `receipt-${ymd}-${hms}-${shortIdFromCaptureID(captureID)}.${ext}`;
}

/** The user's note for the Drive `description` field: trimmed, max 500 chars. */
export function normalizeNote(note) {
  if (typeof note !== 'string') return '';
  const trimmed = note.trim();
  const cps = Array.from(trimmed); // code points, so emoji are never split
  if (cps.length <= NOTE_MAX_CHARS) return trimmed;
  return cps.slice(0, NOTE_MAX_CHARS).join('').trimEnd();
}

/**
 * appProperties for one capture. Every pair is checked against the 124-byte
 * rule; the (optional) card id is truncated to fit if needed.
 */
export function buildAppProperties({ captureID, capturedAt, card }) {
  if (!isValidUUID(captureID)) throw new TypeError('captureID must be a UUID');
  const props = {
    [KEYS.source]: SOURCE_MOBILE,
    [KEYS.captureID]: captureID.toLowerCase(),
    [KEYS.capturedAt]: formatCapturedAt(capturedAt),
  };
  const cardId = typeof card === 'string' ? card.trim() : '';
  if (cardId) {
    const fitted = fitAppProperty(KEYS.card, cardId);
    if (fitted) props[KEYS.card] = fitted;
  }
  for (const [k, v] of Object.entries(props)) {
    // Defensive final guard: nothing leaves this function over the limit.
    if (!appPropertyFits(k, v)) props[k] = fitAppProperty(k, v);
  }
  return props;
}

/** Full Drive file metadata (the JSON part of the multipart upload). */
export function buildFileMetadata({ captureID, capturedAt, card, note, mimeType, name, folderId }) {
  if (mimeType !== JPEG_MIME && mimeType !== PDF_MIME) {
    throw new TypeError(`unsupported mimeType: ${mimeType}`);
  }
  const metadata = {
    name: name || formatFileName(capturedAt, captureID, mimeType),
    mimeType,
    appProperties: buildAppProperties({ captureID, capturedAt, card }),
  };
  if (folderId) metadata.parents = [folderId];
  const description = normalizeNote(note);
  if (description) metadata.description = description;
  return metadata;
}

/** Escapes a value for a single-quoted Drive query string literal. */
export function escapeQueryValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function appPropertyClause(key, value) {
  return `appProperties has { key='${escapeQueryValue(key)}' and value='${escapeQueryValue(value)}' }`;
}

export function inboxFolderQuery() {
  return `mimeType='${FOLDER_MIME}' and trashed=false and ${appPropertyClause(KEYS.inbox, INBOX_MARKER_VALUE)}`;
}

/** Jarvis's cards file, wherever it is (newest wins if there are ever two). */
export function cardsFileQuery() {
  return `${appPropertyClause(KEYS.inbox, CARDS_MARKER_VALUE)} and trashed=false`;
}

export function captureIDQuery(captureID) {
  return `${appPropertyClause(KEYS.captureID, captureID)} and trashed=false`;
}

export function recentQuery() {
  return `${appPropertyClause(KEYS.source, SOURCE_MOBILE)} and trashed=false`;
}

/** Metadata for creating the inbox folder in My Drive root (no parents). */
export function inboxFolderMetadata() {
  return {
    name: INBOX_FOLDER_NAME,
    mimeType: FOLDER_MIME,
    appProperties: { [KEYS.inbox]: INBOX_MARKER_VALUE },
  };
}
