// OAuth helpers (token validity, client-id placeholder check, the optional
// redirect-mode implicit flow used where GIS popups are unreliable). Pure.

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const PLACEHOLDER_CLIENT_ID = 'REPLACE_WITH_WEB_CLIENT_ID.apps.googleusercontent.com';

// Treat a token as expired this long before Google says it is, so a request
// never starts with a token that dies mid-flight.
export const EXPIRY_SKEW_MS = 60_000;

export function isPlaceholderClientId(clientId) {
  if (typeof clientId !== 'string') return true;
  const id = clientId.trim();
  return !id || id.includes('REPLACE_WITH') || !id.endsWith('.apps.googleusercontent.com');
}

/** {accessToken, expiresAt} from an OAuth response's expires_in (seconds). */
export function makeTokenRecord(accessToken, expiresInSec, now) {
  const secs = Number(expiresInSec);
  const ttl = Number.isFinite(secs) && secs > 0 ? secs : 3600;
  return { accessToken, expiresAt: now + ttl * 1000 };
}

export function tokenRecordIsValid(record, now, skewMs = EXPIRY_SKEW_MS) {
  return (
    !!record &&
    typeof record.accessToken === 'string' &&
    record.accessToken.length > 0 &&
    Number.isFinite(record.expiresAt) &&
    record.expiresAt - skewMs > now
  );
}

/** True if a space-separated granted-scope string includes drive.file. */
export function scopeGranted(scopeString, wanted = DRIVE_SCOPE) {
  return typeof scopeString === 'string' && scopeString.split(/\s+/).includes(wanted);
}

/**
 * 'popup' (GIS token client) or 'redirect' (same-window implicit flow).
 * 'auto' picks redirect only for an iOS home-screen (standalone) app, where
 * OAuth popups often never return to the app.
 */
export function resolveAuthMode(configured, { isIOS = false, standalone = false } = {}) {
  if (configured === 'popup' || configured === 'redirect') return configured;
  return isIOS && standalone ? 'redirect' : 'popup';
}

/** Redirect URI for the app page: origin + directory path (index.html stripped). */
export function redirectUriFor(origin, pathname) {
  const path = String(pathname || '/').replace(/index\.html$/, '');
  return `${origin}${path.endsWith('/') ? path : `${path}/`}`;
}

export function buildImplicitAuthUrl({ clientId, redirectUri, state, scope = DRIVE_SCOPE }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'token',
    scope,
    include_granted_scopes: 'true',
    state,
  });
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

/**
 * Parses the URL fragment Google redirects back with.
 * -> null (not an OAuth return) | { error } | { record: {accessToken, expiresAt} }
 */
export function parseImplicitFragment(hash, expectedState, now) {
  const raw = typeof hash === 'string' ? hash.replace(/^#/, '') : '';
  if (!raw) return null;
  const p = new URLSearchParams(raw);
  if (!p.has('access_token') && !p.has('error')) return null;
  if (!expectedState || p.get('state') !== expectedState) return { error: 'state_mismatch' };
  if (p.has('error')) return { error: p.get('error') };
  if (p.has('scope') && !scopeGranted(p.get('scope'))) return { error: 'scope_not_granted' };
  return { record: makeTokenRecord(p.get('access_token'), p.get('expires_in'), now) };
}
