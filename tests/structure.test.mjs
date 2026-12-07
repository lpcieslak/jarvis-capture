// Guards on the app's structure: lib/ stays pure (runs in Node, no DOM),
// and the service worker precaches every file the app needs offline.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARD_COLORS } from '../lib/cards.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

function shellList() {
  const src = read('sw.js');
  const m = src.match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(m, 'SHELL array found in sw.js');
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

describe('lib purity', () => {
  const pure = [...readdirSync(join(root, 'lib')).filter((f) => f.endsWith('.js')).map((f) => `lib/${f}`), 'js/queue-runner.js'];
  for (const f of pure) {
    test(`${f} uses no browser globals`, () => {
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const g of ['window', 'document', 'localStorage', 'sessionStorage', 'indexedDB', 'navigator', 'fetch(']) {
        assert.equal(new RegExp(`\\b${g.replace('(', '\\(')}`).test(src), false, `${f} references ${g}`);
      }
    });
  }
});

describe('service worker shell', () => {
  const shell = shellList();

  test('every precached file exists', () => {
    for (const p of shell) {
      const rel = p === './' ? 'index.html' : p.replace(/^\.\//, '');
      assert.ok(existsSync(join(root, rel)), `missing ${p}`);
    }
  });

  test('every app module is precached', () => {
    const modules = [
      'app.js',
      'config.js',
      ...readdirSync(join(root, 'js')).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`),
      ...readdirSync(join(root, 'lib')).filter((f) => f.endsWith('.js')).map((f) => `lib/${f}`),
    ];
    for (const m of modules) assert.ok(shell.includes(`./${m}`), `${m} not in SHELL`);
  });

  test('icons referenced by the manifest are precached and exist', () => {
    const manifest = JSON.parse(read('manifest.webmanifest'));
    assert.equal(manifest.name, 'Jarvis Capture');
    assert.equal(manifest.display, 'standalone');
    for (const icon of manifest.icons) {
      assert.ok(existsSync(join(root, icon.src)), icon.src);
      assert.ok(shell.includes(`./${icon.src}`), `${icon.src} not precached`);
    }
  });

  test('cache is versioned', () => {
    assert.match(read('sw.js'), /const CACHE_VERSION = '[^']+';/);
  });
});

describe('oauth scope', () => {
  test('only drive.file is requested anywhere', () => {
    const files = ['app.js', 'config.js', ...readdirSync(join(root, 'js')).map((f) => `js/${f}`), ...readdirSync(join(root, 'lib')).map((f) => `lib/${f}`)];
    for (const f of files) {
      const scopes = read(f).match(/https:\/\/www\.googleapis\.com\/auth\/[a-z.]+/g) || [];
      for (const s of scopes) assert.equal(s, 'https://www.googleapis.com/auth/drive.file', `${f}: ${s}`);
    }
  });
});

describe('card chip styles', () => {
  test('every accepted card color has a chip style in light and dark', () => {
    const css = read('styles.css');
    for (const c of CARD_COLORS) {
      assert.ok(css.includes(`.chip--${c} {`), `.chip--${c} missing`);
      assert.equal((css.match(new RegExp(`--chip-${c}:`, 'g')) || []).length, 2, `--chip-${c} needs a light and a dark value`);
    }
  });
});
