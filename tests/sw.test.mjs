// Runs sw.js in a vm sandbox with fake Cache Storage to check the caching rules:
// versioned shell precache, old-cache cleanup, cache-first shell, network-only Google.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(root, 'sw.js'), 'utf8');
const SCOPE = 'https://user.github.io/capture/';

function loadWorker({ existingCaches = [] } = {}) {
  const listeners = {};
  const store = new Map(existingCaches.map((n) => [n, new Map()]));
  const network = [];
  const calls = { skipWaiting: 0, claim: 0 };

  class SwRequest extends Request {
    constructor(input, init) {
      super(typeof input === 'string' ? new URL(input, `${SCOPE}sw.js`).href : input, init);
    }
  }

  const strip = (u) => {
    const x = new URL(u);
    x.search = '';
    return x.href;
  };
  const caches = {
    async open(name) {
      if (!store.has(name)) store.set(name, new Map());
      const c = store.get(name);
      return {
        async addAll(reqs) {
          for (const r of reqs) {
            network.push({ url: r.url, cache: r.cache });
            c.set(r.url, new Response(`cached:${r.url}`));
          }
        },
      };
    },
    async keys() {
      return [...store.keys()];
    },
    async delete(name) {
      return store.delete(name);
    },
    async match(req, opts = {}) {
      const url = typeof req === 'string' ? req : req.url;
      for (const c of store.values()) {
        for (const [k, v] of c) {
          if (k === url || (opts.ignoreSearch && strip(k) === strip(url))) return v.clone();
        }
      }
      return undefined;
    },
  };

  const self = {
    location: new URL(`${SCOPE}sw.js`),
    registration: { scope: SCOPE },
    addEventListener: (type, fn) => (listeners[type] = fn),
    skipWaiting: async () => void calls.skipWaiting++,
    clients: { claim: async () => void calls.claim++ },
  };
  const context = vm.createContext({
    self,
    caches,
    Request: SwRequest,
    Response,
    URL,
    Promise,
    fetch: async (req) => {
      network.push({ url: typeof req === 'string' ? req : req.url, live: true });
      return new Response('from-network');
    },
  });
  vm.runInContext(SRC, context);

  async function dispatchExtendable(type) {
    let p;
    listeners[type]({ waitUntil: (x) => (p = x) });
    await p;
  }

  async function dispatchFetch(url, { method = 'GET', mode = 'cors' } = {}) {
    let responded = null;
    const request = { url, method, mode };
    listeners.fetch({ request, respondWith: (r) => (responded = r) });
    if (!responded) return { intercepted: false };
    const res = await responded;
    return { intercepted: true, body: await res.text() };
  }

  return { store, network, calls, dispatchExtendable, dispatchFetch };
}

describe('service worker', () => {
  test('install precaches the shell into a versioned cache with cache: reload', async () => {
    const w = loadWorker();
    await w.dispatchExtendable('install');
    const names = [...w.store.keys()];
    assert.equal(names.length, 1);
    assert.match(names[0], /^jarvis-capture-shell-.+/);
    const urls = [...w.store.get(names[0]).keys()];
    assert.ok(urls.includes(`${SCOPE}index.html`));
    assert.ok(urls.includes(`${SCOPE}lib/metadata.js`));
    assert.ok(w.network.every((n) => n.cache === 'reload'));
    assert.equal(w.calls.skipWaiting, 1);
  });

  test('activate deletes old app caches only', async () => {
    const w = loadWorker({ existingCaches: ['jarvis-capture-shell-v0', 'someone-else'] });
    await w.dispatchExtendable('install');
    await w.dispatchExtendable('activate');
    const names = [...w.store.keys()];
    assert.equal(names.includes('jarvis-capture-shell-v0'), false);
    assert.equal(names.includes('someone-else'), true);
    assert.equal(names.filter((n) => n.startsWith('jarvis-capture-shell-')).length, 1);
    assert.equal(w.calls.claim, 1);
  });

  test('shell assets are served cache-first', async () => {
    const w = loadWorker();
    await w.dispatchExtendable('install');
    const before = w.network.length;
    const r = await w.dispatchFetch(`${SCOPE}app.js?v=2`);
    assert.deepEqual(r, { intercepted: true, body: `cached:${SCOPE}app.js` });
    assert.equal(w.network.length, before, 'no network hit');
  });

  test('navigations get the cached index.html', async () => {
    const w = loadWorker();
    await w.dispatchExtendable('install');
    const r = await w.dispatchFetch(`${SCOPE}?source=pwa`, { mode: 'navigate' });
    assert.equal(r.body, `cached:${SCOPE}index.html`);
  });

  test('uncached same-origin GET falls back to network', async () => {
    const w = loadWorker();
    await w.dispatchExtendable('install');
    const r = await w.dispatchFetch(`${SCOPE}README.md`);
    assert.equal(r.body, 'from-network');
  });

  test('Google auth and Drive are never intercepted (network-only)', async () => {
    const w = loadWorker();
    await w.dispatchExtendable('install');
    for (const url of [
      'https://www.googleapis.com/drive/v3/files?q=x',
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
      'https://accounts.google.com/gsi/client',
      'https://oauth2.googleapis.com/token',
    ]) {
      assert.deepEqual(await w.dispatchFetch(url), { intercepted: false }, url);
    }
  });

  test('non-GET and other cross-origin requests are not intercepted', async () => {
    const w = loadWorker();
    await w.dispatchExtendable('install');
    assert.equal((await w.dispatchFetch(`${SCOPE}app.js`, { method: 'POST' })).intercepted, false);
    assert.equal((await w.dispatchFetch('https://example.com/x.js')).intercepted, false);
  });
});
