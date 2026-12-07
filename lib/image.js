// Image sizing math and picked-file classification. Pure (the canvas work
// lives in js/imageproc.js).

export const MAX_EDGE = 2000;
export const JPEG_QUALITY = 0.85;
export const PDF_MAX_BYTES = 20 * 1024 * 1024;

/**
 * Size to draw an image so its long edge is at most `maxEdge`, keeping aspect
 * ratio. Never upscales. Returns null for unusable dimensions.
 */
export function targetSize(width, height, maxEdge = MAX_EDGE) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (!(maxEdge > 0)) return null;
  const longEdge = Math.max(width, height);
  if (longEdge <= maxEdge) {
    return { width: Math.round(width) || 1, height: Math.round(height) || 1, scale: 1 };
  }
  const scale = maxEdge / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  };
}

/**
 * What to do with a picked file ({type, name, size}).
 * -> { kind: 'image' } | { kind: 'pdf' } | { kind: 'reject', reason }
 */
export function classifyPickedFile(file) {
  const type = (file && typeof file.type === 'string' ? file.type : '').toLowerCase();
  const name = (file && typeof file.name === 'string' ? file.name : '').toLowerCase();
  const size = file && Number.isFinite(file.size) ? file.size : 0;
  const isPdf = type === 'application/pdf' || (!type && name.endsWith('.pdf'));
  if (isPdf) {
    if (size > PDF_MAX_BYTES) {
      return { kind: 'reject', reason: `PDF is larger than 20 MB (${(size / 1048576).toFixed(1)} MB)` };
    }
    if (size === 0) return { kind: 'reject', reason: 'PDF is empty' };
    return { kind: 'pdf' };
  }
  if (type.startsWith('image/') || (!type && /\.(jpe?g|png|heic|heif|webp|gif)$/.test(name))) {
    return { kind: 'image' };
  }
  return { kind: 'reject', reason: 'Only photos and PDFs are supported' };
}
