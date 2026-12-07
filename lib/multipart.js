// multipart/related body builder for Drive's uploadType=multipart.
// Pure and Blob-agnostic: it returns an ordered list of parts
// [string, media, string]. In the browser wrap them with `new Blob(parts)`
// (strings are encoded as UTF-8); in Node/tests use `partsToBytes` with a
// Uint8Array/ArrayBuffer media part.

const CRLF = '\r\n';
const BOUNDARY_RE = /^[0-9A-Za-z'()+_,\-./:=?]{1,70}$/; // RFC 2046 bchars, no trailing space

export function isValidBoundary(boundary) {
  return typeof boundary === 'string' && BOUNDARY_RE.test(boundary);
}

/** Boundary from random hex (pass e.g. 32 hex chars from crypto). */
export function makeBoundary(randomHex) {
  const b = `jarvis-${String(randomHex)}`;
  if (!isValidBoundary(b)) throw new RangeError('invalid boundary');
  return b;
}

export function buildMultipartRelated({ metadata, media, mediaType, boundary }) {
  if (!isValidBoundary(boundary)) throw new RangeError('invalid boundary');
  if (!mediaType || /[\r\n]/.test(mediaType)) throw new TypeError('invalid media type');
  if (media == null) throw new TypeError('media is required');
  const head =
    `--${boundary}${CRLF}` +
    `Content-Type: application/json; charset=UTF-8${CRLF}${CRLF}` +
    `${JSON.stringify(metadata)}${CRLF}` +
    `--${boundary}${CRLF}` +
    `Content-Type: ${mediaType}${CRLF}${CRLF}`;
  const tail = `${CRLF}--${boundary}--${CRLF}`;
  return {
    contentType: `multipart/related; boundary=${boundary}`,
    parts: [head, media, tail],
  };
}

const encoder = new TextEncoder();

/** Concatenates string / Uint8Array / ArrayBuffer parts into one Uint8Array. */
export function partsToBytes(parts) {
  const chunks = parts.map((p) => {
    if (typeof p === 'string') return encoder.encode(p);
    if (p instanceof Uint8Array) return p;
    if (p instanceof ArrayBuffer) return new Uint8Array(p);
    throw new TypeError('partsToBytes supports string, Uint8Array and ArrayBuffer parts');
  });
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}
