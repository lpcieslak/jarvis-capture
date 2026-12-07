import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildMultipartRelated, isValidBoundary, makeBoundary, partsToBytes } from '../lib/multipart.js';

const decoder = new TextDecoder();

describe('multipart/related body', () => {
  const boundary = makeBoundary('0123456789abcdef0123456789abcdef');
  const metadata = { name: 'receipt.jpg', description: 'Açaí 😀', appProperties: { jarvisSource: 'mobile' } };
  const media = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x0d, 0x0a, 0xff, 0xd9]); // JPEG-ish incl. a raw CRLF

  test('content type carries the boundary', () => {
    const { contentType } = buildMultipartRelated({ metadata, media, mediaType: 'image/jpeg', boundary });
    assert.equal(contentType, `multipart/related; boundary=${boundary}`);
  });

  test('exact layout with CRLF line endings', () => {
    const { parts } = buildMultipartRelated({ metadata, media, mediaType: 'image/jpeg', boundary });
    assert.equal(parts.length, 3);
    assert.equal(parts[1], media, 'media part passed through untouched (Blob-agnostic)');
    const expectedHead =
      `--${boundary}\r\n` +
      'Content-Type: application/json; charset=UTF-8\r\n' +
      '\r\n' +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      'Content-Type: image/jpeg\r\n' +
      '\r\n';
    assert.equal(parts[0], expectedHead);
    assert.equal(parts[2], `\r\n--${boundary}--\r\n`);
  });

  test('no bare LF in the framing', () => {
    const { parts } = buildMultipartRelated({ metadata, media, mediaType: 'image/jpeg', boundary });
    for (const s of [parts[0], parts[2]]) {
      assert.equal(/[^\r]\n/.test(s) || s.startsWith('\n'), false);
    }
  });

  test('byte-level body: media bytes intact, UTF-8 metadata, closing delimiter last', () => {
    const { parts } = buildMultipartRelated({ metadata, media, mediaType: 'image/jpeg', boundary });
    const body = partsToBytes(parts);
    const headBytes = new TextEncoder().encode(parts[0]);
    assert.deepEqual(body.slice(headBytes.length, headBytes.length + media.length), media);
    const text = decoder.decode(body.slice(0, headBytes.length));
    assert.ok(text.includes('"description":"Açaí 😀"'));
    const tail = decoder.decode(body.slice(body.length - (boundary.length + 8)));
    assert.equal(tail, `\r\n--${boundary}--\r\n`);
    // boundary delimiter appears exactly 3 times (2 openings + close)
    const all = decoder.decode(body);
    assert.equal(all.split(`--${boundary}`).length - 1, 3);
  });

  test('metadata JSON round-trips from the body', () => {
    const { parts } = buildMultipartRelated({ metadata, media, mediaType: 'application/pdf', boundary });
    const json = parts[0].split('\r\n\r\n')[1].split('\r\n')[0];
    assert.deepEqual(JSON.parse(json), metadata);
    assert.ok(parts[0].endsWith('Content-Type: application/pdf\r\n\r\n'));
  });

  test('ArrayBuffer media works with partsToBytes', () => {
    const { parts } = buildMultipartRelated({ metadata: {}, media: media.buffer, mediaType: 'image/jpeg', boundary });
    assert.equal(partsToBytes(parts).length, new TextEncoder().encode(parts[0] + parts[2]).length + media.length);
  });

  test('validation', () => {
    assert.throws(() => buildMultipartRelated({ metadata, media, mediaType: 'image/jpeg', boundary: 'bad boundary ' }), RangeError);
    assert.throws(() => buildMultipartRelated({ metadata, media, mediaType: 'image/jpeg\r\nX: y', boundary }), TypeError);
    assert.throws(() => buildMultipartRelated({ metadata, media: null, mediaType: 'image/jpeg', boundary }), TypeError);
    assert.throws(() => partsToBytes(['a', 42]), TypeError);
    assert.equal(isValidBoundary('x'.repeat(70)), true);
    assert.equal(isValidBoundary('x'.repeat(71)), false);
    assert.equal(isValidBoundary(''), false);
    assert.throws(() => makeBoundary('x'.repeat(70)), RangeError);
  });
});
