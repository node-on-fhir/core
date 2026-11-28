// npmPackages/provider-directory/lib/directoryManifest.mjs
//
// File names in the CMS National Directory release manifest
// ({baseUrl}/downloads/manifest.json). CMS has used two forms:
//
//   Practitioner_2026-05-07_2128.ndjson     dated (until 2026)
//   06-Practitioner.ndjson                  numbered, no date (seen 2026-11)
//
// Each downloads as the same name plus ".zst". With the numbered form the
// release date comes from the manifest's generated_at field instead.
// No Meteor or npm imports: runs under node --test
// (tests/directoryManifest.test.mjs).

const DATED_NAME = /^([A-Za-z]+)_(\d{4}-\d{2}-\d{2})_\d{4}\.ndjson(\.zst)?$/;
const NUMBERED_NAME = /^\d+-([A-Za-z]+)\.ndjson(\.zst)?$/;

// { resourceName, releaseDate } for a manifest or downloaded file name, or
// null when the name is neither form.
export function parseManifestFileName(fileName) {
  if (typeof fileName !== 'string') {
    return null;
  }
  const dated = fileName.match(DATED_NAME);
  if (dated) {
    return { resourceName: dated[1], releaseDate: dated[2] };
  }
  const numbered = fileName.match(NUMBERED_NAME);
  if (numbered) {
    return { resourceName: numbered[1], releaseDate: null };
  }
  return null;
}

// Is this a downloaded (compressed) file for exactly this resource?
export function isDownloadedFileFor(fileName, resourceName) {
  if (typeof fileName !== 'string' || !fileName.endsWith('.ndjson.zst')) {
    return false;
  }
  const parsed = parseManifestFileName(fileName);
  return Boolean(parsed) && parsed.resourceName === resourceName;
}
