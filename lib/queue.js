// Pure upload-queue state machine: queued -> uploading -> uploaded | failed.
// No IndexedDB / fetch here; js/uploader.js does the I/O and asks this module
// what the next state is.

export const STATES = Object.freeze({
  QUEUED: 'queued',
  UPLOADING: 'uploading',
  UPLOADED: 'uploaded',
  FAILED: 'failed',
});

export const MAX_ATTEMPTS = 8;
export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_CAP_MS = 5 * 60_000;

// 403 reasons that are really "slow down" and should be retried.
const RATE_LIMIT_403_REASONS = new Set([
  'userRateLimitExceeded',
  'rateLimitExceeded',
  'dailyLimitExceeded',
  'RESOURCE_EXHAUSTED',
]);

// 403 reasons that mean the token lacks the Drive scope (e.g. the user did not
// tick the Drive checkbox on the consent screen): fixable only by signing in.
const AUTH_403_REASONS = new Set([
  'insufficientPermissions',
  'insufficientScopes',
  'ACCESS_TOKEN_SCOPE_INSUFFICIENT',
  'authError',
]);

/**
 * Classifies a failed request.
 *   'auth'      -> token missing/expired/insufficient: wait for a user-initiated sign-in,
 *                  does NOT count as an attempt.
 *   'transient' -> retry with backoff (network, 408, 429, 5xx, rate-limit 403s, 404 on a
 *                  stale cached folder id which the next attempt re-finds).
 *   'permanent' -> retrying won't help (400, 413, other 403s like storageQuotaExceeded).
 */
export function classifyFailure({ status = 0, reason = null, networkError = false } = {}) {
  if (networkError || !status) return 'transient';
  if (status === 401) return 'auth';
  if (status === 403) {
    if (reason && RATE_LIMIT_403_REASONS.has(reason)) return 'transient';
    if (reason && AUTH_403_REASONS.has(reason)) return 'auth';
    return 'permanent';
  }
  if (status === 404 || status === 408 || status === 429) return 'transient';
  if (status >= 500) return 'transient';
  if (status >= 400) return 'permanent';
  return 'transient';
}

/** Delay before the next try after `attempts` failed attempts (5s, 10s, 20s … capped at 5 min). */
export function backoffDelayMs(attempts, { base = BACKOFF_BASE_MS, cap = BACKOFF_CAP_MS } = {}) {
  if (!(attempts > 0)) return 0;
  const exp = Math.min(attempts - 1, 30); // avoid Infinity on silly inputs
  return Math.min(cap, base * 2 ** exp);
}

export function shouldRetry(attempts) {
  return attempts < MAX_ATTEMPTS;
}

export function createQueueItem({ captureID, blob, mimeType, name, card, note, capturedAt }) {
  return {
    captureID,
    blob,
    mimeType,
    name,
    card: card || null,
    note: note || '',
    capturedAt,
    attempts: 0,
    lastError: null,
    state: STATES.QUEUED,
    nextAttemptAt: 0,
    needsAuth: false,
  };
}

export function isDue(item, now) {
  return item.state === STATES.QUEUED && (item.nextAttemptAt || 0) <= now;
}

export function beginUpload(item, now) {
  return { ...item, state: STATES.UPLOADING, needsAuth: false, lastAttemptAt: now };
}

/** An item left in `uploading` (app killed mid-request) goes back to the queue; the
 * captureID dedup check on the next attempt prevents a duplicate upload. */
export function recoverInterrupted(item) {
  return item.state === STATES.UPLOADING ? { ...item, state: STATES.QUEUED } : item;
}

/** User pressed Retry on a failed item. */
export function retryItem(item) {
  return { ...item, state: STATES.QUEUED, attempts: 0, nextAttemptAt: 0, lastError: null, needsAuth: false };
}

function describeFailure(kind, outcome) {
  if (outcome.message) return outcome.message;
  if (outcome.networkError) return 'Network error';
  if (kind === 'auth') return 'Sign-in needed';
  return outcome.status ? `HTTP ${outcome.status}` : 'Upload failed';
}

/**
 * Next item state after an upload attempt.
 * outcome: { ok: true, fileId? } | { ok: false, status?, reason?, networkError?, message? }
 */
export function applyUploadResult(item, outcome, now) {
  if (outcome && outcome.ok) {
    return {
      ...item,
      state: STATES.UPLOADED,
      lastError: null,
      needsAuth: false,
      nextAttemptAt: null,
      uploadedAt: now,
      fileId: outcome.fileId || null,
    };
  }
  const kind = classifyFailure(outcome || {});
  const lastError = describeFailure(kind, outcome || {});
  if (kind === 'auth') {
    // Not an attempt: wait for the user to sign in (never auto-popup).
    return { ...item, state: STATES.QUEUED, needsAuth: true, lastError, nextAttemptAt: 0 };
  }
  const attempts = (item.attempts || 0) + 1;
  if (kind === 'permanent' || !shouldRetry(attempts)) {
    return { ...item, state: STATES.FAILED, attempts, lastError, needsAuth: false, nextAttemptAt: null };
  }
  return {
    ...item,
    state: STATES.QUEUED,
    attempts,
    lastError,
    needsAuth: false,
    nextAttemptAt: now + backoffDelayMs(attempts),
  };
}

/** ms until the earliest queued item is due (0 = now), or null if nothing is waiting. */
export function nextDueIn(items, now) {
  let best = null;
  for (const it of items) {
    if (it.state !== STATES.QUEUED) continue;
    const d = Math.max(0, (it.nextAttemptAt || 0) - now);
    if (best === null || d < best) best = d;
  }
  return best;
}

/** Items still waiting to reach Drive (what "Sign in to upload N pending" counts). */
export function pendingCount(items) {
  return items.filter((it) => it.state === STATES.QUEUED || it.state === STATES.UPLOADING).length;
}

/** Most-recent-first list of uploaded records, capped (for localStorage). */
export function pushUploadedRecord(records, record, max = 20) {
  const rest = (Array.isArray(records) ? records : []).filter((r) => r && r.captureID !== record.captureID);
  return [record, ...rest].slice(0, max);
}
