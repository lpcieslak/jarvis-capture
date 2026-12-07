// Google sign-in for Drive (scope drive.file only).
//
// Rules this module guarantees:
//  - The token + expiry live in sessionStorage only.
//  - signIn() is the ONLY function that can open Google's sign-in UI, and the
//    app calls it only from a click handler. Nothing here re-prompts on expiry:
//    an expired token simply makes getValidToken() return null, and the UI shows
//    a "Sign in" button.

import {
  DRIVE_SCOPE,
  buildImplicitAuthUrl,
  isPlaceholderClientId,
  makeTokenRecord,
  parseImplicitFragment,
  redirectUriFor,
  resolveAuthMode,
  tokenRecordIsValid,
  EXPIRY_SKEW_MS,
} from '../lib/oauth.js';

const TOKEN_KEY = 'jarvisCapture.token';
const STATE_KEY = 'jarvisCapture.oauthState';
const GIS_SRC = 'https://accounts.google.com/gsi/client';

let clientId = null;
let mode = 'popup';
let tokenClient = null;
let expiryTimer = null;
let lastError = null;
const listeners = new Set();

export function onAuthChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      console.error(e);
    }
  }
}

function readRecord() {
  try {
    return JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
  } catch {
    return null;
  }
}

function writeRecord(record) {
  try {
    if (record) sessionStorage.setItem(TOKEN_KEY, JSON.stringify(record));
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable: token lives only as long as nothing reads it again */
  }
  scheduleExpiryNotice(record);
}

// When the token expires, tell the UI (so it can show the Sign in button).
// Never requests a new token by itself.
function scheduleExpiryNotice(record) {
  clearTimeout(expiryTimer);
  expiryTimer = null;
  if (!record || !Number.isFinite(record.expiresAt)) return;
  const ms = record.expiresAt - EXPIRY_SKEW_MS - Date.now();
  if (ms <= 0) return;
  expiryTimer = setTimeout(emit, Math.min(ms + 500, 2 ** 31 - 1));
}

export function getValidToken(now = Date.now()) {
  const r = readRecord();
  return tokenRecordIsValid(r, now) ? r.accessToken : null;
}

export function isSignedIn() {
  return getValidToken() !== null;
}

/** Drop the token (e.g. after a 401). Does not open any UI. */
export function clearToken() {
  writeRecord(null);
  emit();
}

export function getLastError() {
  return lastError;
}

export function isConfigured() {
  return !isPlaceholderClientId(clientId);
}

/** True when signIn() can be called right now (GIS loaded, or redirect mode). */
export function canSignIn() {
  if (!isConfigured()) return false;
  return mode === 'redirect' || tokenClient !== null;
}

function detectPlatform() {
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone =
    window.navigator.standalone === true ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  return { isIOS, standalone };
}

function onTokenResponse(resp) {
  if (!resp || resp.error) {
    lastError = resp && resp.error ? `Sign-in failed: ${resp.error}` : 'Sign-in failed';
    emit();
    return;
  }
  const granted = window.google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE);
  if (!granted) {
    lastError = 'Google Drive access was not granted. Sign in again and allow Drive access.';
    emit();
    return;
  }
  lastError = null;
  writeRecord(makeTokenRecord(resp.access_token, resp.expires_in, Date.now()));
  emit();
}

function loadGis() {
  return new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) return resolve();
    const s = document.createElement('script');
    s.src = GIS_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      s.remove(); // so a later retry can add it again
      reject(new Error('Could not load Google sign-in (offline?)'));
    };
    document.head.appendChild(s);
  });
}

let gisLoading = null;

// Loads GIS and creates the token client. Retried on 'online' if it failed
// (e.g. the app was opened offline). Never requests a token.
function setupPopupClient() {
  if (tokenClient || gisLoading) return;
  gisLoading = loadGis()
    .then(() => {
      tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        callback: onTokenResponse,
        error_callback: (err) => {
          // e.g. popup_closed / popup_failed_to_open
          lastError = err && err.type === 'popup_closed' ? null : `Sign-in failed: ${err?.type || 'unknown'}`;
          emit();
        },
      });
      lastError = null;
      emit();
    })
    .catch((e) => {
      lastError = e.message;
      emit();
    })
    .finally(() => {
      gisLoading = null;
    });
}

function consumeRedirectReturn() {
  const hash = window.location.hash;
  if (!hash || hash.length < 2) return;
  let expected = null;
  try {
    expected = sessionStorage.getItem(STATE_KEY);
    sessionStorage.removeItem(STATE_KEY);
  } catch {
    /* ignore */
  }
  const parsed = parseImplicitFragment(hash, expected, Date.now());
  if (!parsed) return;
  // Remove the token from the address bar / history right away.
  history.replaceState(null, '', window.location.pathname + window.location.search);
  if (parsed.error) {
    lastError =
      parsed.error === 'scope_not_granted'
        ? 'Google Drive access was not granted. Sign in again and allow Drive access.'
        : `Sign-in failed: ${parsed.error}`;
    return;
  }
  lastError = null;
  writeRecord(parsed.record);
}

/** Call once at startup. Loads GIS in the background; never prompts. */
export function initAuth(config) {
  clientId = config.clientId;
  mode = resolveAuthMode(config.authMode, detectPlatform());
  consumeRedirectReturn();
  scheduleExpiryNotice(readRecord());
  if (!isConfigured()) return;
  if (mode === 'popup') {
    setupPopupClient();
    window.addEventListener('online', setupPopupClient);
  }
}

/**
 * Opens Google's sign-in. MUST be called synchronously from a user gesture
 * (click handler), otherwise the browser blocks the popup.
 */
export function signIn() {
  if (!canSignIn()) return false;
  lastError = null;
  if (mode === 'redirect') {
    const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    try {
      sessionStorage.setItem(STATE_KEY, state);
    } catch {
      /* ignore */
    }
    window.location.assign(
      buildImplicitAuthUrl({
        clientId,
        redirectUri: redirectUriFor(window.location.origin, window.location.pathname),
        state,
      }),
    );
    return true;
  }
  tokenClient.requestAccessToken({ prompt: '' });
  return true;
}
