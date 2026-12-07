// Service worker: cache-first app shell, network-only for Google (auth + Drive).
// Bump CACHE_VERSION on every deploy (including config.js edits) so installed
// copies fetch the new shell; old caches are deleted on activate.

const CACHE_VERSION = 'v3';
const CACHE_PREFIX = 'jarvis-capture-shell-';
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;

const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './config.js',
  './manifest.webmanifest',
  './js/auth.js',
  './js/drive.js',
  './js/imageproc.js',
  './js/queue-runner.js',
  './js/store.js',
  './js/uploader.js',
  './lib/cards.js',
  './lib/image.js',
  './lib/metadata.js',
  './lib/multipart.js',
  './lib/oauth.js',
  './lib/queue.js',
  './lib/status.js',
  './icons/icon.svg',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

// Never served from cache (and never intercepted): Google sign-in and Drive.
const NETWORK_ONLY_HOSTS = ['googleapis.com', 'accounts.google.com', 'gstatic.com', 'googleusercontent.com'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isNetworkOnly(url) {
  return NETWORK_ONLY_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (isNetworkOnly(url)) return; // network-only: let the browser handle it
  if (url.origin !== self.location.origin) return; // other cross-origin: untouched

  if (req.mode === 'navigate') {
    const indexUrl = new URL('./index.html', self.registration.scope).href;
    event.respondWith(caches.match(indexUrl).then((hit) => hit || fetch(req)));
    return;
  }
  event.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
});
