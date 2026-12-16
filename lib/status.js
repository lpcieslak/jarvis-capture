// Human status labels for the Recent list. Pure.

import { KEYS } from './metadata.js';
import { STATES } from './queue.js';

export const LABELS = Object.freeze({
  waiting: 'Uploaded — waiting for Jarvis',
  processing: 'Jarvis is reading it…',
  failed: "Jarvis couldn't read it",
});

/**
 * Label for a Drive file from its appProperties (written back by the Mac app).
 * tone: 'pending' | 'working' | 'done' | 'error'
 */
export function remoteStatus(appProperties) {
  const props = appProperties && typeof appProperties === 'object' ? appProperties : {};
  const status = typeof props[KEYS.status] === 'string' ? props[KEYS.status].trim().toLowerCase() : '';
  const summary = typeof props[KEYS.summary] === 'string' ? props[KEYS.summary].trim() : '';
  switch (status) {
    case 'processing':
      return { label: LABELS.processing, tone: 'working' };
    case 'read':
      return { label: summary ? `Read: ${summary}` : 'Read', tone: 'done' };
    case 'failed':
      return { label: LABELS.failed, tone: 'error' };
    default:
      // No status yet, or a value this version doesn't know: it is on Drive and
      // Jarvis hasn't reported anything we understand.
      return { label: LABELS.waiting, tone: 'pending' };
  }
}

/** Label for a local queue item. */
export function localStatus(item, { signedIn = true, online = true, configured = true } = {}) {
  switch (item && item.state) {
    case STATES.UPLOADING:
      return { label: 'Uploading…', tone: 'working' };
    case STATES.FAILED:
      return { label: item.lastError ? `Upload failed: ${item.lastError}` : 'Upload failed', tone: 'error' };
    case STATES.UPLOADED:
      return { label: LABELS.waiting, tone: 'pending' };
    case STATES.QUEUED:
    default:
      if (!configured) return { label: 'Saved on phone — app not set up yet', tone: 'pending' };
      if (!online) return { label: 'Saved on phone — waiting for network', tone: 'pending' };
      if (!signedIn || (item && item.needsAuth)) return { label: 'Saved on phone — sign in to upload', tone: 'pending' };
      if (item && item.attempts > 0) return { label: `Waiting to retry (attempt ${item.attempts + 1})`, tone: 'pending' };
      return { label: 'Waiting to upload', tone: 'pending' };
  }
}

/**
 * Whether the app may show what it knows about the account: the card chips
 * (cached from Jarvis's cards file) and receipts that already left this phone
 * (the Drive list and its cached copy, plus captures uploaded from here). Only
 * with a valid sign-in: once the token expires the page shows just "Detect"
 * and what is still waiting on the phone. With no client id configured nothing
 * can have come from Drive, so there is nothing to hide.
 */
export function showsAccountData({ signedIn = false, configured = true } = {}) {
  return !configured || signedIn;
}

/** One-line note preview. */
export function noteSnippet(text, max = 80) {
  if (typeof text !== 'string') return '';
  const one = text.replace(/\s+/g, ' ').trim();
  const cps = Array.from(one);
  if (cps.length <= max) return one;
  return `${cps.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`;
}
