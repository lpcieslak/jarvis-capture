// Jarvis Capture UI. All pure logic lives in lib/; I/O in js/.

import { CONFIG } from './config.js';
import * as auth from './js/auth.js';
import * as drive from './js/drive.js';
import * as uploader from './js/uploader.js';
import { toUploadJpeg } from './js/imageproc.js';
import { DETECT_LABEL, DETECT_TITLE, findCard, normalizeCards, parseCardsFile, resolveCardChoice } from './lib/cards.js';
import { classifyPickedFile } from './lib/image.js';
import { JPEG_MIME, KEYS, NOTE_MAX_CHARS, PDF_MIME } from './lib/metadata.js';
import { STATES, pendingCount } from './lib/queue.js';
import { LABELS, localStatus, noteSnippet, remoteStatus, showsAccountData } from './lib/status.js';

const CARD_KEY = 'jarvisCapture.card';
const CARDS_CACHE_KEY = 'jarvisCapture.cards';
const RECENT_CACHE_KEY = 'jarvisCapture.recentCache';
const MAX_ROWS = 20;

const $ = (id) => document.getElementById(id);

// Cards come from Jarvis's cards file in Drive (never from this public code);
// the last list read is kept on this phone so it works offline.
let cards = loadCachedCards();
let selectedCard = null; // set by renderChips() from the cards on show
let queueItems = [];
let remoteFiles = loadRecentCache();
let recentError = null;
let refreshing = false;
let busyCount = 0;
let toastTimer = null;
let lastAutoRefresh = 0;

function lsGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function lsSet(key, value) {
  try {
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore (private mode / storage full) */
  }
}

function loadCachedCards() {
  try {
    return normalizeCards(JSON.parse(lsGet(CARDS_CACHE_KEY) || 'null')).cards;
  } catch {
    return [];
  }
}

function loadRecentCache() {
  try {
    const v = JSON.parse(lsGet(RECENT_CACHE_KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// ---------- toast ----------

function toast(message, kind = 'info') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast${kind === 'error' ? ' toast--error' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), kind === 'error' ? 6000 : 3000);
}

// ---------- rendering ----------

function accountVisible() {
  return showsAccountData({ signedIn: auth.isSignedIn(), configured: auth.isConfigured() });
}

// Signed out, the cached cards stay on the phone (for the next sign-in) but are
// never shown: only "Detect" is offered.
function shownCards() {
  return accountVisible() ? cards : [];
}

let chipsShowAccount = null;

function renderChips() {
  const shown = shownCards();
  chipsShowAccount = accountVisible();
  selectedCard = resolveCardChoice(lsGet(CARD_KEY), shown);
  const box = $('cardChips');
  box.replaceChildren();
  const options = [{ id: null, name: DETECT_LABEL, color: null }, ...shown];
  options.forEach((card, i) => {
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'card';
    input.id = `card-${i}`;
    input.className = 'chip-input';
    input.value = card.id || '';
    input.checked = (card.id || null) === selectedCard;
    input.addEventListener('change', () => {
      selectedCard = card.id || null;
      // Picking Detect while signed out (the only choice) keeps the saved card.
      if (chipsShowAccount) lsSet(CARD_KEY, selectedCard || '');
    });
    const label = document.createElement('label');
    label.htmlFor = input.id;
    label.className = card.id ? `chip chip--${card.color}` : 'chip chip--detect';
    label.textContent = card.name;
    if (!card.id) label.title = DETECT_TITLE;
    if (!card.id) input.setAttribute('aria-label', DETECT_TITLE);
    box.append(input, label);
  });
  renderCardsHint();
}

function renderCardsHint() {
  const hint = $('cardsHint');
  let text = '';
  if (!shownCards().length && auth.isConfigured()) {
    text = auth.isSignedIn()
      ? 'Your cards appear here once Jarvis on your Mac has checked Drive (within 10 minutes).'
      : 'Your cards appear here after you sign in.';
  }
  hint.textContent = text;
  hint.hidden = !text;
}

function renderTop() {
  const configured = auth.isConfigured();
  $('setupBanner').hidden = configured;
  $('netPill').hidden = navigator.onLine;

  const box = $('authBox');
  const btn = $('signInBtn');
  const msg = $('authMsg');
  const signedIn = auth.isSignedIn();
  box.hidden = !configured || signedIn;
  if (!box.hidden) {
    const n = pendingCount(queueItems);
    btn.textContent = n > 0 ? `Sign in to upload ${n} pending` : 'Sign in with Google';
    btn.disabled = !auth.canSignIn() || !navigator.onLine;
  }
  const err = auth.getLastError();
  msg.hidden = !err && navigator.onLine;
  msg.textContent = err || (navigator.onLine ? '' : 'You are offline. Receipts are saved and upload when you are back online.');
  $('busyMsg').hidden = busyCount === 0;
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function formatWhen(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const t = d.getTime();
  if (t >= startOfToday) return `Today ${timeFmt.format(d)}`;
  if (t >= startOfToday - 86_400_000) return `Yesterday ${timeFmt.format(d)}`;
  return `${dateFmt.format(d)}, ${timeFmt.format(d)}`;
}

function buildRows() {
  const ctx = { signedIn: auth.isSignedIn(), online: navigator.onLine, configured: auth.isConfigured() };
  const pendingRows = queueItems.map((it) => ({
    key: it.captureID,
    when: it.capturedAt,
    card: it.card,
    note: it.note,
    isPdf: it.mimeType === PDF_MIME,
    status: localStatus(it, ctx),
    item: it,
  }));
  // Signed out (or the token expired): show only what is still on this phone,
  // never the Drive list or its cached copy.
  if (!showsAccountData(ctx)) return pendingRows;

  const pendingIds = new Set(queueItems.map((it) => it.captureID));

  const remoteRows = remoteFiles
    .map((f) => {
      const p = f.appProperties || {};
      return {
        key: p[KEYS.captureID] || f.id,
        when: p[KEYS.capturedAt] || f.createdTime,
        card: p[KEYS.card] || null,
        note: f.description || '',
        isPdf: /\.pdf$/i.test(f.name || ''),
        status: remoteStatus(p),
      };
    })
    .filter((r) => !pendingIds.has(r.key));
  const remoteIds = new Set(remoteRows.map((r) => r.key));
  const oldestRemote = remoteRows.reduce((min, r) => (!min || r.when < min ? r.when : min), null);

  // Uploaded on this phone but not (yet) in the Drive list, e.g. offline or not refreshed.
  const localUploaded = uploader
    .getUploadedRecords()
    .filter((r) => !pendingIds.has(r.captureID) && !remoteIds.has(r.captureID))
    .filter((r) => remoteRows.length < MAX_ROWS || !oldestRemote || r.capturedAt >= oldestRemote)
    .map((r) => ({
      key: r.captureID,
      when: r.capturedAt,
      card: r.card,
      note: r.note,
      isPdf: /\.pdf$/i.test(r.name || ''),
      status: { label: LABELS.waiting, tone: 'pending' },
    }));

  const done = [...remoteRows, ...localUploaded].sort((a, b) => String(b.when).localeCompare(String(a.when)));
  return [...pendingRows, ...done].slice(0, Math.max(MAX_ROWS, pendingRows.length));
}

function renderRow(r) {
  const li = document.createElement('li');
  li.className = 'row';

  const top = document.createElement('div');
  top.className = 'row-top';
  const time = document.createElement('span');
  time.className = 'row-time';
  time.textContent = `${formatWhen(r.when)}${r.isPdf ? ' · PDF' : ''}`;
  top.append(time);
  const card = accountVisible() ? findCard(r.card, cards) : null;
  if (card) {
    const tag = document.createElement('span');
    tag.className = `row-tag chip--${card.color}`;
    tag.textContent = card.name;
    top.append(tag);
  }
  li.append(top);

  const snippet = noteSnippet(r.note);
  if (snippet) {
    const note = document.createElement('div');
    note.className = 'row-note';
    note.textContent = snippet;
    li.append(note);
  }

  const status = document.createElement('div');
  status.className = `row-status tone-${r.status.tone}`;
  status.textContent = r.status.label;
  li.append(status);

  if (r.item && r.item.state === STATES.FAILED) {
    const actions = document.createElement('div');
    actions.className = 'row-actions';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn btn--small';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => uploader.retry(r.item.captureID));
    const discard = document.createElement('button');
    discard.type = 'button';
    discard.className = 'btn btn--small btn--danger';
    discard.textContent = 'Discard';
    discard.addEventListener('click', () => {
      if (confirm('Discard this receipt? It has not reached Drive and will be deleted from this phone.')) {
        uploader.discard(r.item.captureID);
      }
    });
    actions.append(retry, discard);
    li.append(actions);
  }
  return li;
}

function renderRecent() {
  const rows = buildRows();
  $('recentList').replaceChildren(...rows.map(renderRow));
  const msg = $('recentMsg');
  let text = '';
  if (refreshing) text = 'Refreshing…';
  else if (recentError) text = recentError;
  else if (!accountVisible()) {
    text = 'Sign in to see your recent receipts.';
  } else if (!rows.length) text = 'No receipts yet.';
  msg.textContent = text;
  msg.hidden = !text;
  $('refreshBtn').disabled = refreshing;
}

function render() {
  renderTop();
  if (chipsShowAccount !== accountVisible()) renderChips(); // signed in / out / expired
  else renderCardsHint();
  renderRecent();
}

// ---------- data ----------

async function reloadQueue() {
  try {
    queueItems = await uploader.getQueueItems();
  } catch (e) {
    console.error(e);
    toast('Could not open local storage for the upload queue', 'error');
  }
  render();
}

// Reads Jarvis's cards file. Makes sure the inbox folder exists first, so
// Jarvis has a place to put the file. A 401 is rethrown (sign in again);
// anything else keeps the cards we already have.
async function refreshCards(token) {
  try {
    await drive.ensureInboxFolder(token);
    const text = await drive.readCardsFile(token);
    const parsed = text === null ? null : parseCardsFile(text);
    if (!parsed) return;
    for (const w of parsed.warnings) console.warn('[cards]', w);
    cards = parsed.cards;
    lsSet(CARDS_CACHE_KEY, JSON.stringify(cards));
    renderChips();
  } catch (e) {
    if (e && e.status === 401) throw e;
    console.warn('Could not load cards from Drive', e);
  }
}

async function refreshRecent({ manual = false } = {}) {
  const token = auth.getValidToken();
  if (!token) {
    if (manual) toast(auth.isConfigured() ? 'Sign in to load receipts from Drive' : 'App not set up yet (see config.js)');
    render();
    return;
  }
  if (!navigator.onLine) {
    if (manual) toast('You are offline');
    return;
  }
  if (refreshing) return;
  refreshing = true;
  lastAutoRefresh = Date.now();
  render();
  try {
    [remoteFiles] = await Promise.all([drive.listRecent(token), refreshCards(token)]);
    lsSet(RECENT_CACHE_KEY, JSON.stringify(remoteFiles));
    recentError = null;
  } catch (e) {
    if (e && e.status === 401) {
      auth.clearToken(); // shows the Sign in button; never re-prompts on its own
    } else {
      recentError = "Couldn't load recent receipts from Drive.";
    }
  } finally {
    refreshing = false;
    render();
  }
}

// ---------- capture ----------

async function handlePicked(input) {
  const files = Array.from(input.files || []);
  if (!files.length) return;
  const note = $('noteInput').value;
  const card = selectedCard;
  busyCount++;
  render();
  let saved = 0;
  const problems = [];
  try {
    for (const file of files) {
      const kind = classifyPickedFile(file);
      if (kind.kind === 'reject') {
        problems.push(`${file.name || 'File'}: ${kind.reason}`);
        continue;
      }
      try {
        const blob = kind.kind === 'pdf' ? file : await toUploadJpeg(file);
        const mimeType = kind.kind === 'pdf' ? PDF_MIME : JPEG_MIME;
        await uploader.enqueueCapture({ blob, mimeType, card, note });
        saved++;
      } catch (e) {
        console.error(e);
        problems.push(`${file.name || 'File'}: ${e.message || 'could not be saved'}`);
      }
    }
  } finally {
    busyCount--;
    input.value = ''; // allow picking the same file again
  }
  if (saved) {
    $('noteInput').value = '';
    updateNoteCount();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
  const savedMsg = saved ? (saved === 1 ? 'Receipt saved' : `${saved} receipts saved`) : '';
  if (problems.length) toast([savedMsg, ...problems].filter(Boolean).join(' · '), 'error');
  else if (savedMsg) toast(savedMsg);
  await reloadQueue();
  uploader.processQueue();
}

function updateNoteCount() {
  const n = Array.from($('noteInput').value).length;
  $('noteCount').textContent = `${Math.min(n, NOTE_MAX_CHARS)} / ${NOTE_MAX_CHARS}`;
}

// ---------- wiring ----------

function wire() {
  $('cameraInput').addEventListener('change', (e) => handlePicked(e.target));
  $('filesInput').addEventListener('change', (e) => handlePicked(e.target));
  $('noteInput').addEventListener('input', updateNoteCount);

  // The ONLY place a Google sign-in window can be opened: a direct click.
  $('signInBtn').addEventListener('click', () => {
    if (!auth.signIn()) toast('Sign-in is not ready yet — try again in a moment');
  });
  $('refreshBtn').addEventListener('click', () => refreshRecent({ manual: true }));

  auth.onAuthChange(() => {
    render();
    if (auth.isSignedIn()) {
      uploader.processQueue();
      refreshRecent();
    }
  });

  uploader.onQueueChange((detail) => {
    reloadQueue();
    if (detail && detail.uploaded) refreshRecent();
  });

  window.addEventListener('online', () => {
    render();
    uploader.processQueue();
    refreshRecent();
  });
  window.addEventListener('offline', render);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    render(); // the token may have expired while hidden
    uploader.processQueue();
    if (Date.now() - lastAutoRefresh > 30_000) refreshRecent();
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Service worker registration failed', e));
}

async function main() {
  updateNoteCount();
  wire();
  auth.initAuth(CONFIG);
  render(); // draws the chips too, once sign-in is known
  registerServiceWorker();
  await reloadQueue();
  uploader.processQueue();
  refreshRecent();
}

main();
