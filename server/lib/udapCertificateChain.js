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

module.exports = {
  resolveTrustAnchors,
  certificateFromX5cEntry,
  subjectAltNameUris,
  validateClientChain
};
