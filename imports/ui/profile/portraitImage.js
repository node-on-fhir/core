// imports/ui/profile/portraitImage.js
//
// Browser image helpers for the portrait dialog: read a file, crop the square
// thumbnail that goes into Patient.photo[0], and downscale the larger original
// that the portrait history keeps.

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const THUMBNAIL_SIZE = 600;

export function readFileAsDataUrl(file) {
  return new Promise(function(resolve, reject) {
    const reader = new FileReader();
    reader.onload = function() { resolve(reader.result); };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function loadImage(src) {
  return new Promise(function(resolve, reject) {
    const img = new Image();
    img.onload = function() { resolve(img); };
    img.onerror = reject;
    img.src = src;
  });
}

export function attachmentToDataUrl(attachment) {
  return 'data:' + (attachment.contentType || 'image/jpeg') + ';base64,' + attachment.data;
}

function canvasToAttachment(canvas) {
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  return { contentType: 'image/jpeg', data: dataUrl.split(',')[1] };
}

// The square thumbnail stored in Patient.photo[0], capped at 600×600 so the
// base64 stays small.
export async function cropToAttachment(imageSrc, cropPixels) {
  const image = await loadImage(imageSrc);
  const canvas = document.createElement('canvas');
  const size = Math.min(THUMBNAIL_SIZE, cropPixels.width);
  canvas.width = size;
  canvas.height = size;
  canvas.getContext('2d').drawImage(
    image,
    cropPixels.x, cropPixels.y, cropPixels.width, cropPixels.height,
    0, 0, size, size
  );
  return canvasToAttachment(canvas);
}

// The uncropped image, re-encoded as JPEG with its long edge capped, kept in
// the portrait history.
export async function downscaleToAttachment(imageSrc, maxEdge) {
  const image = await loadImage(imageSrc);
  const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvasToAttachment(canvas);
}
