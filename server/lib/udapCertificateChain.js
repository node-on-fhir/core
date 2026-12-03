// server/lib/udapCertificateChain.js
//
// Trust decisions for UDAP client certificates (the x5c chain on a software
// statement or a client assertion).
//
//   - Trust anchors come from settings.private.x509.trustAnchors (a list of
//     PEM certificates). When that list is empty, the bundled EMR Direct TEST
//     CA is used outside production; in production an empty list means no
//     anchors, and every chain is refused (fail closed).
//   - A trust store is built per validation from the anchors only. A
//     certificate that arrives in a request, or is fetched from an address
//     named in one, is only ever an untrusted link in the chain.
//   - The chain (leaf, then any intermediates from x5c or fetched through the
//     leaf's authorityInfoAccess) must verify up to an anchor, with every
//     certificate inside its validity period.
//   - When the leaf lists URIs in its subjectAltName, the `iss` of the signed
//     statement must be one of them.
//
// CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/udapCertificateChain.test.mjs).

const forge = require('node-forge');
const crypto = require('crypto');

function isPemCertificate(value) {
  return typeof value === 'string' && value.includes('-----BEGIN CERTIFICATE-----');
}

// input: { configuredPems, bundledTestCaPem, isProduction }
// Returns { anchors: [pem], source: 'settings' | 'bundled-test-ca' | 'none' }.
function resolveTrustAnchors(input) {
  const configured = Array.isArray(input && input.configuredPems)
    ? input.configuredPems.filter(isPemCertificate)
    : [];
  if (configured.length > 0) {
    return { anchors: configured, source: 'settings' };
  }
  if (input && input.isProduction !== true && isPemCertificate(input.bundledTestCaPem)) {
    return { anchors: [input.bundledTestCaPem], source: 'bundled-test-ca' };
  }
  return { anchors: [], source: 'none' };
}

// An x5c entry is base64 DER (RFC 7515); a PEM string is accepted too.
function certificateFromX5cEntry(entry) {
  if (typeof entry !== 'string' || entry.length === 0) {
    throw new Error('x5c entry is not a string');
  }
  if (isPemCertificate(entry)) {
    return forge.pki.certificateFromPem(entry);
  }
  const der = forge.util.decode64(entry.replace(/\s+/g, ''));
  return forge.pki.certificateFromAsn1(forge.asn1.fromDer(der));
}

function subjectAltNameUris(certificate) {
  const extension = certificate && typeof certificate.getExtension === 'function'
    ? certificate.getExtension('subjectAltName')
    : null;
  if (!extension || !Array.isArray(extension.altNames)) {
    return [];
  }
  return extension.altNames
    .filter(function(altName) { return altName.type === 6 && typeof altName.value === 'string'; })
    .map(function(altName) { return altName.value; });
}

function sameCertificate(a, b) {
  try {
    return forge.pki.certificateToPem(a) === forge.pki.certificateToPem(b);
  } catch (error) {
    return false;
  }
}

function refuse(reason) {
  return { valid: false, reason: reason };
}

// input: {
//   leaf            forge certificate (already parsed), or
//   x5c             the JWS header's x5c array (leaf first)
//   intermediates   further forge certificates (e.g. fetched via AIA)
//   anchors         PEM trust anchors (from resolveTrustAnchors)
//   iss             the signed statement's iss claim
//   now             Date used for the validity check (default: current time)
// }
// Returns { valid: true, leaf } or { valid: false, reason }. Never throws.
function validateClientChain(input) {
  const anchors = Array.isArray(input && input.anchors) ? input.anchors.filter(isPemCertificate) : [];
  if (anchors.length === 0) {
    return refuse('no trust anchors are configured');
  }

  let leaf = input.leaf || null;
  const chain = [];
  try {
    const x5c = Array.isArray(input.x5c) ? input.x5c : [];
    if (!leaf) {
      if (x5c.length === 0) {
        return refuse('no client certificate');
      }
      leaf = certificateFromX5cEntry(x5c[0]);
    }
    chain.push(leaf);
    x5c.slice(1).forEach(function(entry) { chain.push(certificateFromX5cEntry(entry)); });
    (Array.isArray(input.intermediates) ? input.intermediates : []).forEach(function(certificate) {
      if (!certificate) {
        return;
      }
      // Certificates are used exactly as parsed from the bytes that were
      // received; re-encoding one can change those bytes and break its
      // signature.
      if (!chain.some(function(existing) { return sameCertificate(existing, certificate); })) {
        chain.push(certificate);
      }
    });
  } catch (parseError) {
    return refuse('client certificate could not be parsed');
  }

  let caStore;
  try {
    caStore = forge.pki.createCaStore(anchors);
  } catch (anchorError) {
    return refuse('a configured trust anchor could not be parsed');
  }

  // A trust anchor presented again inside the chain adds nothing; drop it so
  // the chain ends at the store.
  const untrusted = chain.filter(function(certificate, index) {
    return index === 0 || !caStore.hasCertificate(certificate);
  });
  if (caStore.hasCertificate(leaf)) {
    return refuse('a trust anchor cannot be used as a client certificate');
  }

  try {
    forge.pki.verifyCertificateChain(caStore, untrusted, {
      validityCheckDate: input.now instanceof Date ? input.now : new Date()
    });
  } catch (chainError) {
    const message = chainError && (chainError.message || chainError.error);
    return refuse('certificate chain does not lead to a trust anchor' + (message ? ' (' + message + ')' : ''));
  }

  const uris = subjectAltNameUris(leaf);
  if (uris.length > 0) {
    if (typeof input.iss !== 'string' || !uris.includes(input.iss)) {
      return refuse('iss is not one of the URIs in the certificate subjectAltName');
    }
  }

  return { valid: true, leaf: leaf, subjectAltNameUris: uris };
}

// The DER bytes of an x5c entry (base64 DER, or PEM), as a Buffer.
function x5cEntryDer(entry) {
  if (typeof entry !== 'string' || entry.length === 0) {
    throw new Error('x5c entry is not a string');
  }
  const body = isPemCertificate(entry)
    ? entry.replace(/-----BEGIN CERTIFICATE-----/, '').replace(/-----END CERTIFICATE-----[\s\S]*$/, '')
    : entry;
  const der = Buffer.from(body.replace(/\s+/g, ''), 'base64');
  if (der.length === 0) {
    throw new Error('x5c entry is empty');
  }
  return der;
}

// SHA-256 of the certificate exactly as it was sent (lowercase hex).
function fingerprintOfX5cEntry(entry) {
  return crypto.createHash('sha256').update(x5cEntryDer(entry)).digest('hex');
}

function commonName(certificate) {
  const field = certificate && certificate.subject && typeof certificate.subject.getField === 'function'
    ? certificate.subject.getField('CN')
    : null;
  return field && typeof field.value === 'string' ? field.value : null;
}

// Does this certificate name the registered client? The registered `iss` must
// be one of its subjectAltName URIs; a certificate with no URI names is
// matched on its common name (the rule registration applies).
function certificateIdentifiesClient(certificate, registeredIss) {
  if (typeof registeredIss !== 'string' || registeredIss.length === 0) {
    return false;
  }
  const uris = subjectAltNameUris(certificate);
  if (uris.length > 0) {
    return uris.includes(registeredIss);
  }
  return commonName(certificate) === registeredIss;
}

// What to keep on the client record when a UDAP registration succeeds, so the
// token endpoint can later tell whether a presented certificate is this
// client's: the fingerprint of the leaf as sent, and the untrusted
// intermediates of its validated chain (public certificates).
function registrationBinding(x5c, intermediates) {
  const entries = Array.isArray(x5c) ? x5c : [];
  const chainPems = [];
  entries.slice(1).forEach(function(entry) {
    try { chainPems.push(forge.pki.certificateToPem(certificateFromX5cEntry(entry))); } catch (error) { /* skip an unreadable entry */ }
  });
  (Array.isArray(intermediates) ? intermediates : []).forEach(function(certificate) {
    try {
      const pem = forge.pki.certificateToPem(certificate);
      if (!chainPems.includes(pem)) { chainPems.push(pem); }
    } catch (error) { /* skip */ }
  });
  return {
    udap_certificate_sha256: fingerprintOfX5cEntry(entries[0]),
    udap_chain_pems: chainPems
  };
}

// Token endpoint: is the certificate in a client_assertion's x5c header one
// this registered client may authenticate with?
//   - the very certificate it registered with (same bytes), still inside its
//     validity period; or
//   - a certificate that chains to a trust anchor (using the intermediates in
//     x5c and those kept from registration) and names the registered client.
// input: { x5c, client, anchors, now }
// Returns { valid: true, via, certificatePem } or { valid: false, reason }.
function validateRegisteredClientCertificate(input) {
  const client = input && input.client;
  const x5c = Array.isArray(input && input.x5c) ? input.x5c : [];
  if (!client || typeof client !== 'object') {
    return refuse('unknown client');
  }
  if (x5c.length === 0) {
    return refuse('no client certificate');
  }
  let leaf;
  let fingerprint;
  try {
    leaf = certificateFromX5cEntry(x5c[0]);
    fingerprint = fingerprintOfX5cEntry(x5c[0]);
  } catch (parseError) {
    return refuse('client certificate could not be parsed');
  }
  const now = input.now instanceof Date ? input.now : new Date();
  if (now < leaf.validity.notBefore || now > leaf.validity.notAfter) {
    return refuse('client certificate is outside its validity period');
  }
  const certificatePem = forge.pki.certificateToPem(leaf);

  if (typeof client.udap_certificate_sha256 === 'string' && client.udap_certificate_sha256.length === 64) {
    const registered = Buffer.from(client.udap_certificate_sha256, 'hex');
    const presented = Buffer.from(fingerprint, 'hex');
    if (registered.length === presented.length && crypto.timingSafeEqual(registered, presented)) {
      return { valid: true, via: 'registered-certificate', certificatePem: certificatePem };
    }
  }

  if (!certificateIdentifiesClient(leaf, client.iss)) {
    return refuse('the certificate does not name the registered client');
  }
  const storedIntermediates = [];
  (Array.isArray(client.udap_chain_pems) ? client.udap_chain_pems : []).forEach(function(pem) {
    try { storedIntermediates.push(forge.pki.certificateFromPem(pem)); } catch (error) { /* skip */ }
  });
  const chain = validateClientChain({ x5c: x5c, intermediates: storedIntermediates, anchors: input.anchors, iss: client.iss, now: now });
  if (!chain.valid) {
    return refuse(chain.reason);
  }
  return { valid: true, via: 'chain', certificatePem: certificatePem };
}

module.exports = {
  x5cEntryDer,
  fingerprintOfX5cEntry,
  certificateIdentifiesClient,
  registrationBinding,
  validateRegisteredClientCertificate,
  resolveTrustAnchors,
  certificateFromX5cEntry,
  subjectAltNameUris,
  validateClientChain
};
