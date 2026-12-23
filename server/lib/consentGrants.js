// server/lib/consentGrants.js
//
// Turns one FHIR Consent from an access-policy pack into one grant record
// for the access list: role x resource type x actions, with an optional
// confidentiality ceiling. One consent, one grant.
//
// The shape is the one the seeded defaults use:
//   provision.type 'deny' (the base), with ONE nested provision of type
//   'permit' carrying actor[0].role, action[].coding[].code, class[0].code
//   and optionally a confidentiality label.
// The label is read from provision.provision[0].securityLabel (FHIR R4), and
// from the older securityLevel[].coding[] shape the consent form writes.
// Several labels mean "up to the highest".
//
// Anything else is reported as a problem and yields no grant: a pack consent
// that cannot be read must never become access by accident. That means:
//   - the top-level provision is a bare deny (no period, actor, action, class,
//     label, purpose, data or code of its own) and there is exactly one;
//   - the nested provision carries nothing that would narrow it (period,
//     dataPeriod, purpose, data, code, a further provision, a second actor),
//     because this shape cannot express it and dropping it would widen access;
//   - a modifierExtension on the Consent, the top-level provision or the
//     nested provision is refused (FHIR: reject modifiers not understood);
//   - several role codings must agree on the role's display (a code-only
//     coding states no display and is not compared; at least one must);
//   - a label container that is not an array, or a coding that is not an
//     object, is unreadable, never "no limit"; a container that is present
//     but empty (securityLabel: [], securityLevel: [], or a securityLevel
//     entry with coding: []) states no label and is a problem too. Only an
//     absent key means "no ceiling from the consent";
//   - a coding's code decides: an unknown code is a problem even if its
//     display is valid, and a code and display naming different levels is a
//     problem; a code key that is present but not a non-empty string is a
//     problem; the display is used only when there is no code key;
//   - a stated action list must yield lowercase action codes; no action key
//     at all means ['access'].
//
// CommonJS, no dependencies: used by Meteor and by node --test.

const LABEL_CODES = ['U', 'L', 'M', 'N', 'R', 'V'];
const LABEL_BY_DISPLAY = Object.assign(Object.create(null), {
  'unrestricted': 'U', 'low': 'L', 'moderate': 'M', 'normal': 'N',
  'restricted': 'R', 'very restricted': 'V', 'very-restricted': 'V'
});
const ACTION_CODE_PATTERN = /^[a-z][a-z-]{0,31}$/;
const NESTED_FORBIDDEN = ['period', 'dataPeriod', 'purpose', 'data', 'code', 'provision', 'modifierExtension'];
const TOP_FORBIDDEN = ['period', 'dataPeriod', 'purpose', 'data', 'code', 'actor', 'action', 'class', 'securityLabel', 'securityLevel', 'modifierExtension'];
const RESOURCE_TYPE_PATTERN = /^[A-Z][A-Za-z]{1,63}$/;

function problem(id, text) {
  return { ok: false, id: typeof id === 'string' ? id : '', problem: text };
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function levelOfDisplay(display) {
  const key = display.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(LABEL_BY_DISPLAY, key) ? LABEL_BY_DISPLAY[key] : null;
}

// 'N', 'normal', 'Normal' -> 'N'; anything unreadable or contradictory -> null.
// A non-empty code decides; the display is a fallback only when there is no
// code key at all.
function labelCode(coding) {
  if (!isObject(coding)) {
    return null;
  }
  if (coding.code !== undefined && (typeof coding.code !== 'string' || coding.code.trim().length === 0)) {
    return null;
  }
  const hasCode = typeof coding.code === 'string' && coding.code.trim().length > 0;
  const hasDisplay = typeof coding.display === 'string' && coding.display.trim().length > 0;
  if (hasCode) {
    const byCode = coding.code.trim().toUpperCase();
    if (!LABEL_CODES.includes(byCode)) {
      return null;
    }
    if (hasDisplay) {
      const byDisplay = levelOfDisplay(coding.display);
      if (byDisplay !== null && byDisplay !== byCode) {
        return null;
      }
    }
    return byCode;
  }
  return hasDisplay ? levelOfDisplay(coding.display) : null;
}

// The codings that state a confidentiality label, in either shape. Returns
// { problem } when a container is malformed.
function labelCodings(nested) {
  const codings = [];
  if (nested.securityLabel !== undefined) {
    if (!Array.isArray(nested.securityLabel)) {
      return { problem: 'securityLabel is not an array, so its confidentiality label cannot be read' };
    }
    if (nested.securityLabel.length === 0) {
      return { problem: 'securityLabel is present but empty, so it states no confidentiality label' };
    }
    nested.securityLabel.forEach(function(coding) { codings.push(coding); });
  }
  if (nested.securityLevel !== undefined) {
    if (!Array.isArray(nested.securityLevel)) {
      return { problem: 'securityLevel is not an array, so its confidentiality label cannot be read' };
    }
    if (nested.securityLevel.length === 0) {
      return { problem: 'securityLevel is present but empty, so it states no confidentiality label' };
    }
    for (const concept of nested.securityLevel) {
      if (!isObject(concept) || !Array.isArray(concept.coding)) {
        return { problem: 'a securityLevel entry has no readable coding array, so its confidentiality label cannot be read' };
      }
      if (concept.coding.length === 0) {
        return { problem: 'a securityLevel entry has an empty coding array, so it states no confidentiality label' };
      }
      concept.coding.forEach(function(coding) { codings.push(coding); });
    }
  }
  return { codings: codings };
}

function consentToGrant(consent) {
  if (!consent || typeof consent !== 'object' || Array.isArray(consent)) {
    return problem('', 'not a Consent record');
  }
  const id = consent.id;
  if (typeof id !== 'string' || id.length === 0) {
    return problem('', 'the Consent has no id');
  }
  if (consent.resourceType !== 'Consent') {
    return problem(id, 'resourceType is not Consent');
  }
  if (consent.status !== 'active') {
    return problem(id, 'the Consent is not active');
  }
  if (consent.modifierExtension !== undefined) {
    return problem(id, 'the Consent carries a modifierExtension, which a pack Consent cannot express');
  }
  let top = consent.provision;
  if (Array.isArray(top)) {
    if (top.length !== 1) {
      return problem(id, 'a pack Consent carries exactly one provision');
    }
    top = top[0];
  }
  if (!isObject(top)) {
    return problem(id, 'the Consent has no nested provision');
  }
  if (top.type !== 'deny') {
    return problem(id, 'the top-level provision must be a deny base');
  }
  for (const key of TOP_FORBIDDEN) {
    if (top[key] !== undefined) {
      return problem(id, 'the top-level deny base carries ' + key + ', which a pack Consent cannot express');
    }
  }
  const nestedList = Array.isArray(top.provision) ? top.provision : [];
  if (nestedList.length === 0) {
    return problem(id, 'the Consent has no nested provision');
  }
  if (nestedList.length > 1) {
    return problem(id, 'a pack Consent carries exactly one nested provision');
  }
  const nested = nestedList[0];
  if (!isObject(nested) || nested.type !== 'permit') {
    return problem(id, 'the nested provision is not a permit');
  }
  for (const key of NESTED_FORBIDDEN) {
    if (nested[key] !== undefined) {
      return problem(id, 'the nested provision carries ' + key + ', which a pack Consent cannot express');
    }
  }
  if (Array.isArray(nested.actor) && nested.actor.length > 1) {
    return problem(id, 'a pack Consent names exactly one actor');
  }

  const roleCodings = nested.actor && nested.actor[0] && nested.actor[0].role && Array.isArray(nested.actor[0].role.coding)
    ? nested.actor[0].role.coding : [];
  // A coding with no display (code only) states no role and is left out of
  // the comparison; at least one coding must state one.
  const roleDisplays = roleCodings.map(function(coding) {
    return isObject(coding) && typeof coding.display === 'string' ? coding.display.trim() : '';
  }).filter(function(display) { return display.length > 0; });
  const role = roleDisplays.length > 0 ? roleDisplays[0] : '';
  if (role.length === 0) {
    return problem(id, 'the nested provision names no role (actor[0].role.coding[0].display)');
  }
  if (roleDisplays.some(function(display) { return display !== role; })) {
    return problem(id, 'the role codings name different roles (actor[0].role.coding[].display differ)');
  }

  const classes = Array.isArray(nested.class) ? nested.class : [];
  if (classes.length > 1) {
    return problem(id, 'a pack Consent names exactly one resource type');
  }
  const resource = classes[0] && typeof classes[0].code === 'string' ? classes[0].code : '';
  if (!RESOURCE_TYPE_PATTERN.test(resource)) {
    return problem(id, 'the nested provision names no valid resource type (class[0].code)');
  }

  const action = [];
  if (nested.action === undefined) {
    action.push('access');
  } else {
    if (!Array.isArray(nested.action)) {
      return problem(id, 'the nested provision action is not an array');
    }
    for (const concept of nested.action) {
      if (!isObject(concept) || !Array.isArray(concept.coding)) {
        return problem(id, 'an action entry has no readable coding array');
      }
      for (const coding of concept.coding) {
        if (!isObject(coding) || typeof coding.code !== 'string' || !ACTION_CODE_PATTERN.test(coding.code)) {
          return problem(id, 'an action code is not a readable lowercase action name');
        }
        if (!action.includes(coding.code)) {
          action.push(coding.code);
        }
      }
    }
    if (action.length === 0) {
      return problem(id, 'the nested provision states an action list that yields no action');
    }
  }

  const read = labelCodings(nested);
  if (read.problem) {
    return problem(id, read.problem);
  }
  let maxConfidentiality = null;
  for (const coding of read.codings) {
    const code = labelCode(coding);
    if (code === null) {
      return problem(id, 'the nested provision carries a confidentiality label that is not on the HL7 scale');
    }
    if (maxConfidentiality === null || LABEL_CODES.indexOf(code) > LABEL_CODES.indexOf(maxConfidentiality)) {
      maxConfidentiality = code;
    }
  }

  return {
    ok: true,
    grant: { id: id, role: role, resource: resource, action: action, attributes: ['*'], maxConfidentiality: maxConfidentiality }
  };
}

module.exports = { LABEL_CODES, consentToGrant };
