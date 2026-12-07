// Canvas downscale + JPEG re-encode for picked photos.

import { JPEG_QUALITY, MAX_EDGE, targetSize } from '../lib/image.js';

async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      // 'from-image' applies the EXIF orientation, so portrait phone photos stay upright.
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bmp, width: bmp.width, height: bmp.height, release: () => bmp.close && bmp.close() };
    } catch {
      /* fall through to <img> (older Safari, or options unsupported) */
    }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch (e) {
    URL.revokeObjectURL(url);
    throw new Error("Couldn't read this image (unsupported format?)");
  }
  // Modern browsers apply EXIF orientation to <img> (CSS image-orientation: from-image).
  return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
}

/** Returns a JPEG Blob with the long edge <= 2000 px. */
export async function toUploadJpeg(file) {
  const decoded = await decode(file);
  try {
    const size = targetSize(decoded.width, decoded.height, MAX_EDGE);
    if (!size) throw new Error("Couldn't read this image (no size)");
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; // flatten transparency (PNG screenshots) onto white
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, size.width, size.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
    // Free the backing store promptly; iOS caps total canvas memory.
    canvas.width = 0;
    canvas.height = 0;
    if (!blob) throw new Error("Couldn't convert this image");
    return blob;
  } finally {
    decoded.release();
  }
}
