// imports/ui/profile/completionModel.js
//
// Pure profile-completion model for the My Profile page (design handoff
// "State Management" section). No imports — testable standalone.
//
// Weights: account 15 · patient record linked 25 · email verified 10 ·
// photo 10 · phone+address 10 · ≥1 linked external record 10 · ≥1 device 10 ·
// consent reviewed 10.  nextSteps = the first three undone, in this order.
//
// Packages may contribute further steps (WorkflowRegistry profileSteps). Each
// is placed after the step its `after` names, or at the end, and the score is
// taken as a share of the total weight. With no contributed steps the total
// is 100 and every score is what it was.

// No imports at all: the unit test for this file runs in CI on a bare checkout,
// before any npm install, so even lodash is out of reach.

// Read a dotted path ('emails.0.verified') from a value that may be missing
// anywhere along the way.
function get(source, path, fallback) {
  let current = source;
  const keys = String(path).split('.');
  for (let index = 0; index < keys.length; index++) {
    if (current === null || current === undefined) {
      return fallback;
    }
    current = current[keys[index]];
  }
  return current === undefined ? fallback : current;
}

// Contributed steps as registered ({ id, label, isDone(user), weight, after,
// to }) → evaluated ({ id, label, weight, after, to, done }). A step whose
// isDone throws counts as not done, and the failure is reported.
export function evaluateContributedSteps(registeredSteps, user) {
  return (Array.isArray(registeredSteps) ? registeredSteps : []).filter(function(step) {
    return step && step.id && step.label;
  }).map(function(step) {
    let done = false;
    try {
      done = typeof step.isDone === 'function' && step.isDone(user) === true;
    } catch (error) {
      console.warn('[completionModel] Profile step isDone failed; treating the step as not done:', step.id, get(error, 'message'));
    }
    return {
      id: step.id,
      label: step.label,
      weight: typeof step.weight === 'number' && step.weight > 0 ? step.weight : 0,
      after: step.after || null,
      to: step.to || null,
      done: done
    };
  });
}

// Insert each contributed step after the step its `after` names. A step whose
// anchor is unknown, and any step whose id is already taken, goes last or is
// dropped respectively.
function placeContributedSteps(coreSteps, extraSteps) {
  const steps = coreSteps.slice();
  const unplaced = [];
  (Array.isArray(extraSteps) ? extraSteps : []).forEach(function(extra) {
    if (!extra || !extra.id || steps.some(function(step) { return step.id === extra.id; })) {
      return;
    }
    const anchorIndex = steps.findIndex(function(step) { return step.id === extra.after; });
    if (anchorIndex === -1) {
      unplaced.push(extra);
      return;
    }
    // Keep several steps that share an anchor in the order they were given.
    let insertAt = anchorIndex + 1;
    while (insertAt < steps.length && steps[insertAt].after === extra.after && steps[insertAt].contributed) {
      insertAt++;
    }
    steps.splice(insertAt, 0, Object.assign({}, extra, { contributed: true }));
  });
  unplaced.forEach(function(extra) {
    if (!steps.some(function(step) { return step.id === extra.id; })) {
      steps.push(Object.assign({}, extra, { contributed: true }));
    }
  });
  return steps;
}

export function computeProfileCompletion({ user, patient, linkedRecords, devices, consents, extraSteps } = {}) {
  const hasPhone = Boolean(get(patient, 'telecom', []).find(function(t) { return get(t, 'system') === 'phone' && get(t, 'value'); }));
  const hasAddress = Boolean(get(patient, 'address.0'));

  const coreSteps = [
    { id: 'account', label: 'Create your account', weight: 15, done: Boolean(user) },
    { id: 'patient', label: 'Link a patient record', weight: 25, done: Boolean(patient) },
    { id: 'email', label: 'Verify your email', weight: 10, done: Boolean(get(user, 'emails.0.verified')) },
    { id: 'photo', label: 'Add a profile photo', weight: 10, done: Boolean(get(patient, 'photo.0')) },
    { id: 'contact', label: 'Add phone & address', weight: 10, done: hasPhone && hasAddress },
    { id: 'linked', label: 'Link an external record', weight: 10, done: (linkedRecords || []).length > 0 },
    { id: 'device', label: 'Add a device', weight: 10, done: (devices || []).length > 0 },
    { id: 'consent', label: 'Review a consent', weight: 10, done: (consents || []).length > 0 }
  ];

  const steps = placeContributedSteps(coreSteps, extraSteps);

  const totalWeight = steps.reduce(function(sum, step) {
    return sum + (step.weight || 0);
  }, 0);
  const doneWeight = steps.reduce(function(sum, step) {
    return sum + (step.done ? (step.weight || 0) : 0);
  }, 0);
  const score = totalWeight > 0 ? Math.round((doneWeight / totalWeight) * 100) : 0;

  const nextSteps = steps.filter(function(step) { return !step.done; }).slice(0, 3);

  return { score, steps, nextSteps };
}

export default computeProfileCompletion;
