// server/lib/selfSignedCertificate.js
//
// Builds the self-signed X.509 certificate the server publishes in its UDAP
// metadata (x5c) from the server's own key pair.
//
// What a UDAP client checks, and so what this sets:
//   - Subject Alternative Name: a URI entry equal to the `iss` of the signed
//     metadata (the FHIR base URL, e.g. https://example.org/baseR4). The root
//     URL and the host name are added too.
//   - Subject = Issuer (self-signed), from the operator-supplied name fields.
//   - A random serial number, one-year validity, SHA-256 signature.
//
// Pure (no Meteor imports): the caller passes the root URL and FHIR path.
// CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/selfSignedCertificate.test.mjs).

const forge = require('node-forge');
const { signCertificateSha256 } = require('./certificateSigning.js');

// The distinguished-name fields an operator may set, in DN order, with the
// X.520 upper bounds. `country` is an ISO 3166 two-letter code.
const NAME_FIELDS = [
  { key: 'commonName', attribute: { name: 'commonName' }, maxLength: 64 },
  { key: 'organization', attribute: { name: 'organizationName' }, maxLength: 64 },
  { key: 'organizationalUnit', attribute: { shortName: 'OU' }, maxLength: 64 },
  { key: 'locality', attribute: { name: 'localityName' }, maxLength: 128 },
  { key: 'state', attribute: { shortName: 'ST' }, maxLength: 128 },
  { key: 'country', attribute: { name: 'countryName' }, maxLength: 2 }
];

function fail(message) {
  const error = new Error(message);
  error.code = 'invalid-certificate-request';
  return error;
}

// Root URL -> { rootUrl (no trailing slash), hostname }. http is allowed so a
// localhost development server can generate a certificate too.
function parseRootUrl(rootUrl) {
  let parsed;
  try {
    parsed = new URL(String(rootUrl || ''));
  } catch (error) {
    throw fail('The server root URL is not a valid URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw fail('The server root URL must be http or https');
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return {
    rootUrl: parsed.protocol + '//' + parsed.host + pathname,
    hostname: parsed.hostname
  };
}

// The Subject Alternative Names for a server at `rootUrl` whose FHIR base is
// `rootUrl/fhirPath`. The FHIR base comes first: it is the one UDAP matches.
function subjectAltNamesFor(rootUrl, fhirPath) {
  const root = parseRootUrl(rootUrl);
  const cleanPath = String(fhirPath || '').replace(/^\/+|\/+$/g, '');
  const names = [];
  if (cleanPath) {
    names.push({ type: 6, value: root.rootUrl + '/' + cleanPath });
  }
  names.push({ type: 6, value: root.rootUrl });
  // type 7 = IP address, type 2 = DNS name
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(root.hostname)) {
    names.push({ type: 7, ip: root.hostname });
  } else {
    names.push({ type: 2, value: root.hostname.replace(/^\[|\]$/g, '') });
  }
  return names;
}

// Cleans the operator-supplied name fields. Blank fields are left out of the
// certificate; commonName falls back to the server's host name.
function normalizeSubject(subject, hostname) {
  const input = (subject && typeof subject === 'object') ? subject : {};
  const cleaned = {};

  NAME_FIELDS.forEach(function(field) {
    const raw = input[field.key];
    if (raw === undefined || raw === null) {
      return;
    }
    if (typeof raw !== 'string') {
      throw fail(field.key + ' must be text');
    }
    const value = raw.trim();
    if (!value) {
      return;
    }
    if (/[\u0000-\u001f\u007f]/.test(value)) {
      throw fail(field.key + ' contains control characters');
    }
    if (value.length > field.maxLength) {
      throw fail(field.key + ' must be at most ' + field.maxLength + ' characters');
    }
    cleaned[field.key] = value;
  });

  if (cleaned.country) {
    if (!/^[A-Za-z]{2}$/.test(cleaned.country)) {
      throw fail('country must be a two-letter ISO country code (for example US)');
    }
    cleaned.country = cleaned.country.toUpperCase();
  }
  if (!cleaned.commonName) {
    cleaned.commonName = hostname;
  }
  return cleaned;
}

function distinguishedNameAttributes(cleanedSubject) {
  const attributes = [];
  NAME_FIELDS.forEach(function(field) {
    if (cleanedSubject[field.key]) {
      attributes.push(Object.assign({}, field.attribute, { value: cleanedSubject[field.key] }));
    }
  });
  return attributes;
}

// A positive serial of up to 16 bytes (leading byte kept below 0x80 so the
// DER integer is not read as negative).
function randomSerialNumber() {
  const hex = forge.util.bytesToHex(forge.random.getBytesSync(16));
  const first = (parseInt(hex.slice(0, 2), 16) & 0x7f) || 0x01;
  return ('0' + first.toString(16)).slice(-2) + hex.slice(2);
}

// options: { privateKeyPem, publicKeyPem, rootUrl, fhirPath, subject, now }
// Returns { certificatePem, subject, subjectAltNames, notAfter }.
function buildSelfSignedCertificate(options) {
  const settings = options || {};
  if (!settings.privateKeyPem || !settings.publicKeyPem) {
    throw fail('A server key pair is required before a certificate can be generated');
  }

  const root = parseRootUrl(settings.rootUrl);
  const subject = normalizeSubject(settings.subject, root.hostname);
  const subjectAltNames = subjectAltNamesFor(settings.rootUrl, settings.fhirPath);

  const privateKey = forge.pki.privateKeyFromPem(settings.privateKeyPem);
  const publicKey = forge.pki.publicKeyFromPem(settings.publicKeyPem);

  const certificate = forge.pki.createCertificate();
  certificate.publicKey = publicKey;
  certificate.serialNumber = randomSerialNumber();

  const notBefore = settings.now instanceof Date ? new Date(settings.now.getTime()) : new Date();
  const notAfter = new Date(notBefore.getTime());
  notAfter.setFullYear(notAfter.getFullYear() + 1);
  certificate.validity.notBefore = notBefore;
  certificate.validity.notAfter = notAfter;

  const attributes = distinguishedNameAttributes(subject);
  certificate.setSubject(attributes);
  certificate.setIssuer(attributes);

  certificate.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, critical: true },
    { name: 'subjectAltName', altNames: subjectAltNames },
    { name: 'subjectKeyIdentifier' }
  ]);

  signCertificateSha256(certificate, privateKey);

  return {
    certificatePem: forge.pki.certificateToPem(certificate),
    subject: subject,
    subjectAltNames: subjectAltNames.map(function(entry) { return entry.value || entry.ip; }),
    notAfter: notAfter
  };
}

module.exports = {
  NAME_FIELDS: NAME_FIELDS.map(function(field) { return { key: field.key, maxLength: field.maxLength }; }),
  subjectAltNamesFor: subjectAltNamesFor,
  normalizeSubject: normalizeSubject,
  buildSelfSignedCertificate: buildSelfSignedCertificate
};
