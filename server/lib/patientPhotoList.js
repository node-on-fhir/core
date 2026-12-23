// server/lib/patientPhotoList.js
//
// Patient.photo as a list: photo[0] is the current photo; photo[1..] are the
// urls of earlier photos, most recent first. Only url entries are kept there
// (never image bytes): an uploaded or generated photo's history is its portrait
// DocumentReference (server/lib/portraitHistory.js).
//
// Genuine CommonJS: loaded by Meteor and by node --test.

const MAX_PAST_PHOTO_URLS = 10;
const MAX_URL_LENGTH = 2048;

// http(s) or site-relative ("/images/a.jpg"); never javascript:, data: or protocol-relative.
function isKeepablePhotoUrl(url) {
  if (typeof url !== 'string' || url === '' || url.length > MAX_URL_LENGTH) { return false; }
  if (url.indexOf('https://') === 0 || url.indexOf('http://') === 0) { return true; }
  return url.charAt(0) === '/' && url.charAt(1) !== '/';
}

/**
 * buildPhotoList(newAttachment, existingPhotos) -> the Patient.photo array to store.
 *   newAttachment: the already-cleaned current photo ({ contentType?, url?, data? })
 *   existingPhotos: the Patient.photo array being replaced
 */
function buildPhotoList(newAttachment, existingPhotos) {
  const head = newAttachment;
  const headUrl = head && typeof head.url === 'string' ? head.url : '';
  const seen = {};
  const past = [];
  (Array.isArray(existingPhotos) ? existingPhotos : []).forEach(function(entry) {
    const url = entry && typeof entry === 'object' ? entry.url : null;
    if (!isKeepablePhotoUrl(url) || url === headUrl || seen[url] || past.length >= MAX_PAST_PHOTO_URLS) { return; }
    seen[url] = true;
    const kept = {};
    if (typeof entry.contentType === 'string' && entry.contentType) { kept.contentType = entry.contentType; }
    kept.url = url;
    past.push(kept);
  });
  return [head].concat(past);
}

module.exports = {
  MAX_PAST_PHOTO_URLS: MAX_PAST_PHOTO_URLS,
  isKeepablePhotoUrl: isKeepablePhotoUrl,
  buildPhotoList: buildPhotoList
};
