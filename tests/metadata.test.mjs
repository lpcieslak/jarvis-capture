import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_PROPERTY_MAX_BYTES,
  KEYS,
  appPropertyFits,
  buildAppProperties,
  buildFileMetadata,
  captureIDQuery,
  escapeQueryValue,
  fitAppProperty,
  formatCapturedAt,
  formatFileName,
  inboxFolderMetadata,
  inboxFolderQuery,
  isValidUUID,
  normalizeNote,
  recentQuery,
  shortIdFromCaptureID,
  truncateUtf8,
  utf8ByteLength,
  uuidV4FromBytes,
} from '../lib/metadata.js';

const ID = '3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f';
const bytes = (s) => new TextEncoder().encode(s).length;

describe('utf8 helpers', () => {
  test('byte length counts multi-byte characters', () => {
    assert.equal(utf8ByteLength('abc'), 3);
    assert.equal(utf8ByteLength('Açaí'), 6);
    assert.equal(utf8ByteLength('😀'), 4);
    assert.equal(utf8ByteLength(''), 0);
  });

  test('truncateUtf8 never splits a code point', () => {
    assert.equal(truncateUtf8('😀😀', 5), '😀');
    assert.equal(truncateUtf8('😀😀', 3), '');
    assert.equal(truncateUtf8('Açaí', 2), 'A');
    assert.equal(truncateUtf8('Açaí', 3), 'Aç');
    assert.equal(truncateUtf8('abc', 10), 'abc');
    assert.equal(truncateUtf8('abc', 0), '');
    assert.equal(truncateUtf8('abc', -1), '');
  });
});

describe('124-byte appProperties rule', () => {
  test('fitAppProperty keeps values that fit and truncates ones that do not', () => {
    const key = KEYS.card; // 10 bytes -> 114 bytes of room
    assert.equal(fitAppProperty(key, 'x'.repeat(114)), 'x'.repeat(114));
    assert.equal(fitAppProperty(key, 'x'.repeat(115)), 'x'.repeat(114));
    const emoji = fitAppProperty(key, '😀'.repeat(40)); // 160 bytes
    assert.ok(bytes(key) + bytes(emoji) <= APP_PROPERTY_MAX_BYTES);
    assert.equal(emoji, '😀'.repeat(28)); // 112 bytes; a 29th would be 116
    const accents = fitAppProperty(key, 'á'.repeat(100)); // 2 bytes each
    assert.equal(accents, 'á'.repeat(57));
  });

  test('fitAppProperty rejects keys that leave no room', () => {
    assert.throws(() => fitAppProperty('k'.repeat(124), 'v'), RangeError);
    assert.throws(() => fitAppProperty('', 'v'), TypeError);
    assert.equal(fitAppProperty('k'.repeat(123), 'vv'), 'v');
  });

  test('appPropertyFits boundary', () => {
    assert.equal(appPropertyFits('a'.repeat(62), 'b'.repeat(62)), true);
    assert.equal(appPropertyFits('a'.repeat(62), 'b'.repeat(63)), false);
    assert.equal(appPropertyFits('jarvisCard', 'é'.repeat(57)), true); // 10 + 114
    assert.equal(appPropertyFits('jarvisCard', `${'é'.repeat(57)}x`), false);
  });

  test('buildAppProperties: required keys, no card for Detect', () => {
    const p = buildAppProperties({ captureID: ID, capturedAt: new Date(Date.UTC(2026, 10, 30, 14, 3, 5, 789)) });
    assert.deepEqual(p, {
      jarvisSource: 'mobile',
      jarvisCaptureID: ID,
      jarvisCapturedAt: '2026-11-30T14:03:05Z',
    });
    assert.equal('jarvisCard' in p, false);
  });

  test('buildAppProperties: card included when chosen, blank card omitted', () => {
    const at = '2026-01-02T03:04:05Z';
    assert.equal(buildAppProperties({ captureID: ID, capturedAt: at, card: 'card-b' }).jarvisCard, 'card-b');
    assert.equal(buildAppProperties({ captureID: ID, capturedAt: at, card: '  ' }).jarvisCard, undefined);
    assert.equal(buildAppProperties({ captureID: ID, capturedAt: at, card: null }).jarvisCard, undefined);
  });

  test('every pair from buildAppProperties fits 124 bytes, even with a huge multi-byte card id', () => {
    const p = buildAppProperties({ captureID: ID, capturedAt: new Date(), card: '💳'.repeat(100) });
    for (const [k, v] of Object.entries(p)) {
      assert.ok(bytes(k) + bytes(v) <= 124, `${k} is ${bytes(k) + bytes(v)} bytes`);
    }
    assert.ok(p.jarvisCard.length > 0);
    assert.ok(/^(💳)+$/u.test(p.jarvisCard));
  });

  test('buildAppProperties validates captureID and date', () => {
    assert.throws(() => buildAppProperties({ captureID: 'nope', capturedAt: new Date() }), TypeError);
    assert.throws(() => buildAppProperties({ captureID: ID, capturedAt: 'not a date' }), RangeError);
  });

  test('captureID is normalized to lowercase', () => {
    const p = buildAppProperties({ captureID: ID.toUpperCase(), capturedAt: new Date() });
    assert.equal(p.jarvisCaptureID, ID);
  });
});

describe('note -> description', () => {
  test('trims and drops empty / whitespace notes', () => {
    assert.equal(normalizeNote('  lunch  '), 'lunch');
    assert.equal(normalizeNote(''), '');
    assert.equal(normalizeNote('   \n\t '), '');
    assert.equal(normalizeNote(undefined), '');
    assert.equal(normalizeNote(42), '');
  });

  test('caps at 500 characters without splitting emoji', () => {
    assert.equal(normalizeNote('a'.repeat(500)), 'a'.repeat(500));
    assert.equal(normalizeNote('a'.repeat(501)), 'a'.repeat(500));
    const emoji = normalizeNote('😀'.repeat(600));
    assert.equal(Array.from(emoji).length, 500);
    assert.ok(emoji.endsWith('😀'));
    // cut point lands on whitespace -> trailing space trimmed
    assert.equal(normalizeNote(`${'a'.repeat(499)} bcd`), 'a'.repeat(499));
  });

  test('multi-byte notes go in description untouched (not appProperties)', () => {
    const md = buildFileMetadata({
      captureID: ID,
      capturedAt: '2026-11-30T14:03:05Z',
      note: '  Açaí com a equipe 😀 '.repeat(1),
      mimeType: 'image/jpeg',
      folderId: 'folder123',
    });
    assert.equal(md.description, 'Açaí com a equipe 😀');
    assert.equal(Object.values(md.appProperties).some((v) => v.includes('Açaí')), false);
    assert.deepEqual(md.parents, ['folder123']);
    assert.equal(md.mimeType, 'image/jpeg');
  });

  test('no description key when the note is blank', () => {
    const md = buildFileMetadata({ captureID: ID, capturedAt: new Date(), note: '   ', mimeType: 'application/pdf' });
    assert.equal('description' in md, false);
    assert.equal('parents' in md, false);
    assert.ok(md.name.endsWith('.pdf'));
  });

  test('rejects unsupported mime types', () => {
    assert.throws(() => buildFileMetadata({ captureID: ID, capturedAt: new Date(), mimeType: 'image/png' }), TypeError);
  });

  test('uses the stored name when provided (stable across retries)', () => {
    const md = buildFileMetadata({
      captureID: ID,
      capturedAt: new Date(),
      mimeType: 'image/jpeg',
      name: 'receipt-20260101-000000-3f2a9c.jpg',
    });
    assert.equal(md.name, 'receipt-20260101-000000-3f2a9c.jpg');
  });
});

describe('file names (local time)', () => {
  test('pads single-digit month, day, hour, minute, second', () => {
    const d = new Date(2026, 0, 5, 7, 8, 9);
    assert.equal(formatFileName(d, ID), 'receipt-20260105-070809-3f2a9c.jpg');
  });

  test('around midnight and year end', () => {
    assert.equal(formatFileName(new Date(2026, 11, 31, 23, 59, 59), ID), 'receipt-20261231-235959-3f2a9c.jpg');
    assert.equal(formatFileName(new Date(2027, 0, 1, 0, 0, 0), ID), 'receipt-20270101-000000-3f2a9c.jpg');
  });

  test('pdf extension and short id', () => {
    assert.equal(formatFileName(new Date(2026, 10, 30, 12, 0, 0), ID, 'application/pdf'), 'receipt-20261130-120000-3f2a9c.pdf');
    assert.equal(shortIdFromCaptureID('ABCDEF12-0000-4000-8000-000000000000'), 'abcdef');
    assert.throws(() => shortIdFromCaptureID('x'), TypeError);
  });

  test('matches the contract pattern', () => {
    assert.match(formatFileName(new Date(), ID), /^receipt-\d{8}-\d{6}-[0-9a-f]{6}\.jpg$/);
  });

  test('capturedAt is UTC with seconds precision', () => {
    assert.equal(formatCapturedAt(new Date(Date.UTC(2026, 1, 3, 4, 5, 6, 999))), '2026-02-03T04:05:06Z');
    assert.equal(formatCapturedAt('2026-02-03T04:05:06.123+02:00'), '2026-02-03T02:05:06Z');
    assert.throws(() => formatCapturedAt('garbage'), RangeError);
  });
});

describe('uuid', () => {
  test('uuidV4FromBytes sets version and variant', () => {
    const id = uuidV4FromBytes(new Uint8Array(16).fill(0xff));
    assert.equal(id, 'ffffffff-ffff-4fff-bfff-ffffffffffff');
    assert.ok(isValidUUID(id));
    assert.equal(uuidV4FromBytes(new Uint8Array(16)), '00000000-0000-4000-8000-000000000000');
    assert.throws(() => uuidV4FromBytes(new Uint8Array(15)), RangeError);
  });

  test('isValidUUID', () => {
    assert.equal(isValidUUID(ID), true);
    assert.equal(isValidUUID(`${ID}x`), false);
    assert.equal(isValidUUID(null), false);
  });
});

describe('Drive queries', () => {
  test('escapes backslashes before quotes', () => {
    assert.equal(escapeQueryValue("O'Brien"), "O\\'Brien");
    assert.equal(escapeQueryValue('a\\b'), 'a\\\\b');
    assert.equal(escapeQueryValue("\\'"), "\\\\\\'");
    assert.equal(escapeQueryValue('plain'), 'plain');
  });

  test('inbox folder query is exactly the contract string', () => {
    assert.equal(
      inboxFolderQuery(),
      "mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='jarvisInbox' and value='receipts' }",
    );
  });

  test('captureID query', () => {
    assert.equal(
      captureIDQuery(ID),
      `appProperties has { key='jarvisCaptureID' and value='${ID}' } and trashed=false`,
    );
    assert.equal(
      captureIDQuery("it's\\x"),
      "appProperties has { key='jarvisCaptureID' and value='it\\'s\\\\x' } and trashed=false",
    );
  });

  test('recent query is by source, not folder', () => {
    assert.equal(recentQuery(), "appProperties has { key='jarvisSource' and value='mobile' } and trashed=false");
    assert.equal(recentQuery().includes('in parents'), false);
  });

  test('inbox folder metadata', () => {
    assert.deepEqual(inboxFolderMetadata(), {
      name: 'Jarvis Receipts Inbox',
      mimeType: 'application/vnd.google-apps.folder',
      appProperties: { jarvisInbox: 'receipts' },
    });
  });
});
