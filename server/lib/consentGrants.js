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
// that cannot be read must never become access by accident.
//
// CommonJS, no dependencies: used by Meteor and by node --test.

const LABEL_CODES = ['U', 'L', 'M', 'N', 'R', 'V'];
const LABEL_BY_DISPLAY = {
  'unrestricted': 'U', 'low': 'L', 'moderate': 'M', 'normal': 'N',
  'restricted': 'R', 'very restricted': 'V', 'very-restricted': 'V'
};
const RESOURCE_TYPE_PATTERN = /^[A-Z][A-Za-z]{1,63}$/;

function problem(id, text) {
  return { ok: false, id: typeof id === 'string' ? id : '', problem: text };
}

// 'N', 'normal', 'Normal' -> 'N'; anything else -> null.
function labelCode(coding) {
  if (!coding || typeof coding !== 'object') {
    return null;
  }
  if (typeof coding.code === 'string' && LABEL_CODES.includes(coding.code.trim().toUpperCase())) {
    return coding.code.trim().toUpperCase();
  }
  if (typeof coding.display === 'string') {
    const byDisplay = LABEL_BY_DISPLAY[coding.display.trim().toLowerCase()];
    return byDisplay || null;
  }
  return null;
}

// The codings that state a confidentiality label, in either shape.
function labelCodings(nested) {
  const codings = [];
  if (Array.isArray(nested.securityLabel)) {
    nested.securityLabel.forEach(function(coding) { codings.push(coding); });
  }
  if (Array.isArray(nested.securityLevel)) {
    nested.securityLevel.forEach(function(concept) {
      (concept && Array.isArray(concept.coding) ? concept.coding : []).forEach(function(coding) { codings.push(coding); });
    });
  }
  return codings;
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
  const top = Array.isArray(consent.provision) ? consent.provision[0] : consent.provision;
  const nestedList = top && Array.isArray(top.provision) ? top.provision : [];
  if (nestedList.length === 0) {
    return problem(id, 'the Consent has no nested provision');
  }
  if (nestedList.length > 1) {
    return problem(id, 'a pack Consent carries exactly one nested provision');
  }
  const nested = nestedList[0];
  if (!nested || nested.type !== 'permit') {
    return problem(id, 'the nested provision is not a permit');
  }

  const roleCoding = nested.actor && nested.actor[0] && nested.actor[0].role && Array.isArray(nested.actor[0].role.coding)
    ? nested.actor[0].role.coding[0] : null;
  const role = roleCoding && typeof roleCoding.display === 'string' ? roleCoding.display.trim() : '';
  if (role.length === 0) {
    return problem(id, 'the nested provision names no role (actor[0].role.coding[0].display)');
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
  (Array.isArray(nested.action) ? nested.action : []).forEach(function(concept) {
    (concept && Array.isArray(concept.coding) ? concept.coding : []).forEach(function(coding) {
      if (coding && typeof coding.code === 'string' && coding.code.length > 0 && !action.includes(coding.code)) {
        action.push(coding.code);
      }
    });
  });
  if (action.length === 0) {
    action.push('access');
  }

  let maxConfidentiality = null;
  for (const coding of labelCodings(nested)) {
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
