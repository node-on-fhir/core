// npmPackages/pacio-core/lib/patientFetchRun.mjs
//
// Pure helpers for treating a patient record fetch as an import run.
// No Meteor or npm imports: runs under node --test
// (lib/patientFetchRun.test.mjs).
//
// Two concerns:
//   1. Carrying the selected patient across the hospital sign-in. Connect &
//      Fetch leaves the app for the hospital's page, which is a full page
//      load, so the in-memory selection is gone on return. A small note is
//      kept in sessionStorage for the round trip only.
//   2. Keeping import-run tags intact when a later fetch updates a record an
//      earlier run created.

export const LAUNCH_NOTE_KEY = 'pacio.patientFetch.launchNote';

// A sign-in that takes longer than this is treated as abandoned.
export const LAUNCH_NOTE_MAX_AGE_MS = 15 * 60 * 1000;

export const IMPORT_RUN_TAG_SYSTEM = 'urn:honeycomb:import-run';
export const IMPORT_TYPE_TAG_SYSTEM = 'urn:honeycomb:import-type';

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

// The note written just before leaving for the hospital sign-in. Holds the
// selected patient's MongoDB _id and nothing else about them. Returns null
// when there is nothing worth keeping.
export function buildLaunchNote(input) {
  const options = input || {};
  if (!isNonEmptyString(options.state) || !isNonEmptyString(options.patientMongoId) || !isNonEmptyString(options.userId)) {
    return null;
  }
  return JSON.stringify({
    state: options.state,
    patientMongoId: options.patientMongoId,
    userId: options.userId,
    createdAt: typeof options.now === 'number' ? options.now : Date.now()
  });
}

// Read the note back on return. It is honoured only for the same launch
// (state), the same signed-in account, and within the age limit. Anything
// else returns null, so a stale or foreign note never picks a patient.
export function readLaunchNote(raw, expected) {
  const check = expected || {};
  if (!isNonEmptyString(raw)) {
    return null;
  }
  let note = null;
  try {
    note = JSON.parse(raw);
  } catch (error) {
    return null;
  }
  if (!note || typeof note !== 'object') {
    return null;
  }
  if (!isNonEmptyString(note.patientMongoId) || !isNonEmptyString(note.state) || !isNonEmptyString(note.userId)) {
    return null;
  }
  if (note.state !== check.state || note.userId !== check.userId) {
    return null;
  }
  const now = typeof check.now === 'number' ? check.now : Date.now();
  const age = now - Number(note.createdAt);
  if (!isFinite(age) || age < 0 || age > LAUNCH_NOTE_MAX_AGE_MS) {
    return null;
  }
  return note.patientMongoId;
}

function isProvenanceTag(tag) {
  return Boolean(tag) && (tag.system === IMPORT_RUN_TAG_SYSTEM || tag.system === IMPORT_TYPE_TAG_SYSTEM);
}

// When a fetch updates a record that an earlier run created, the incoming
// copy has no run tags. Carry the stored ones over so the earlier run can
// still be flushed. Returns the tag list to store.
export function keepProvenanceTags(existingTags, incomingTags) {
  const incoming = Array.isArray(incomingTags) ? incomingTags.slice() : [];
  const existing = Array.isArray(existingTags) ? existingTags : [];
  existing.filter(isProvenanceTag).forEach(function(tag) {
    const present = incoming.some(function(candidate) {
      return candidate && candidate.system === tag.system && candidate.code === tag.code;
    });
    if (!present) {
      incoming.push(tag);
    }
  });
  return incoming;
}

// Which patient the run attached to, in the vocabulary the import-run
// registry already uses.
export function attachmentSourceFor(outcome) {
  const result = outcome || {};
  if (result.linked === true) {
    return 'selected';
  }
  if (result.patientCreated === true) {
    return 'payload-created';
  }
  return 'unlinked';
}
