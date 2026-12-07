import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { PDF_MAX_BYTES, classifyPickedFile, targetSize } from '../lib/image.js';

describe('targetSize (max 2000 px long edge)', () => {
  test('landscape 4032x3024 -> 2000x1500', () => {
    assert.deepEqual(targetSize(4032, 3024), { width: 2000, height: 1500, scale: 2000 / 4032 });
  });

  test('portrait 3024x4032 -> 1500x2000', () => {
    const s = targetSize(3024, 4032);
    assert.equal(s.width, 1500);
    assert.equal(s.height, 2000);
  });

  test('already small is not upscaled', () => {
    assert.deepEqual(targetSize(800, 600), { width: 800, height: 600, scale: 1 });
  });

  test('exactly 2000 on the long edge is unchanged', () => {
    assert.deepEqual(targetSize(2000, 1000), { width: 2000, height: 1000, scale: 1 });
    assert.deepEqual(targetSize(1000, 2000), { width: 1000, height: 2000, scale: 1 });
    assert.deepEqual(targetSize(2000, 2000), { width: 2000, height: 2000, scale: 1 });
  });

  test('2001 is scaled down', () => {
    const s = targetSize(2001, 1000);
    assert.equal(s.width, 2000);
    assert.equal(s.height, 1000); // 999.5 rounds up
    const t = targetSize(1001, 2001);
    assert.equal(t.height, 2000);
    assert.equal(t.width, 1000); // 1001 * 2000/2001 = 1000.4998 -> 1000
  });

  test('extreme aspect ratio never produces a zero dimension', () => {
    const s = targetSize(100000, 10);
    assert.equal(s.width, 2000);
    assert.equal(s.height, 1);
  });

  test('zero, negative and non-finite dims -> null', () => {
    assert.equal(targetSize(0, 100), null);
    assert.equal(targetSize(100, 0), null);
    assert.equal(targetSize(0, 0), null);
    assert.equal(targetSize(-5, 100), null);
    assert.equal(targetSize(NaN, 100), null);
    assert.equal(targetSize(Infinity, 100), null);
    assert.equal(targetSize(100, 100, 0), null);
  });

  test('custom max edge', () => {
    assert.deepEqual(targetSize(1000, 500, 100), { width: 100, height: 50, scale: 0.1 });
  });

  test('result never exceeds the max edge', () => {
    for (const [w, h] of [[4033, 3025], [3001, 2999], [12345, 6789], [2999, 4001]]) {
      const s = targetSize(w, h);
      assert.ok(Math.max(s.width, s.height) <= 2000, `${w}x${h}`);
    }
  });
});

describe('classifyPickedFile', () => {
  test('images', () => {
    assert.equal(classifyPickedFile({ type: 'image/jpeg', name: 'a.jpg', size: 10 }).kind, 'image');
    assert.equal(classifyPickedFile({ type: 'image/heic', name: 'a.heic', size: 10 }).kind, 'image');
    assert.equal(classifyPickedFile({ type: '', name: 'IMG_1.JPG', size: 10 }).kind, 'image');
  });

  test('pdf within limit passes through', () => {
    assert.equal(classifyPickedFile({ type: 'application/pdf', name: 'r.pdf', size: PDF_MAX_BYTES }).kind, 'pdf');
    assert.equal(classifyPickedFile({ type: '', name: 'r.PDF', size: 1000 }).kind, 'pdf');
  });

  test('pdf over 20 MB is rejected with a message', () => {
    const r = classifyPickedFile({ type: 'application/pdf', name: 'big.pdf', size: PDF_MAX_BYTES + 1 });
    assert.equal(r.kind, 'reject');
    assert.match(r.reason, /20 MB/);
  });

  test('empty pdf and other types rejected', () => {
    assert.equal(classifyPickedFile({ type: 'application/pdf', name: 'e.pdf', size: 0 }).kind, 'reject');
    assert.equal(classifyPickedFile({ type: 'text/plain', name: 'a.txt', size: 5 }).kind, 'reject');
    assert.equal(classifyPickedFile(null).kind, 'reject');
  });
});
