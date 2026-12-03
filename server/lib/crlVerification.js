// server/lib/crlVerification.js
//
// Read a certificate revocation list (DER) and say whether it can be relied
// on. A CRL is fetched over plain HTTP from an address named in a
// certificate, so its contents mean nothing until its signature has been
// verified against the certificate authority that is supposed to have issued
// it. An unsigned or wrongly signed list could simply leave out the revoked
// certificate.
//
//   readCrl(der, issuerCertificatePems, now) ->
//     { verified: true, revokedSerialNumbers, thisUpdate, nextUpdate, stale }
//     { verified: false, reason }
//
// CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/crlVerification.test.mjs).

const asn1js = require('asn1js');
const crypto = require('crypto');

// signatureAlgorithm OID -> digest name for crypto.verify
const SIGNATURE_DIGESTS = {
  '1.2.840.113549.1.1.11': 'sha256',   // sha256WithRSAEncryption
  '1.2.840.113549.1.1.12': 'sha384',
  '1.2.840.113549.1.1.13': 'sha512',
  '1.2.840.10045.4.3.2': 'sha256',     // ecdsa-with-SHA256
  '1.2.840.10045.4.3.3': 'sha384',
  '1.2.840.10045.4.3.4': 'sha512'
  // SHA-1 signatures (1.2.840.113549.1.1.5) are deliberately not accepted.
};

function refuse(reason) {
  return { verified: false, reason: reason };
}

function isTime(node) {
  return node instanceof asn1js.UTCTime || node instanceof asn1js.GeneralizedTime;
}

function toBuffer(view) {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength);
}

function publicKeyOf(certificatePem) {
  return new crypto.X509Certificate(certificatePem).publicKey;
}

function readCrl(der, issuerCertificatePems, now) {
  if (!Buffer.isBuffer(der) || der.length === 0) {
    return refuse('no revocation list');
  }
  const issuers = Array.isArray(issuerCertificatePems)
    ? issuerCertificatePems.filter(function(pem) { return typeof pem === 'string' && pem.includes('-----BEGIN CERTIFICATE-----'); })
    : [];
  if (issuers.length === 0) {
    return refuse('no issuer certificate to verify the revocation list against');
  }

  let list;
  try {
    const parsed = asn1js.fromBER(der.buffer.slice(der.byteOffset, der.byteOffset + der.byteLength));
    if (parsed.offset === -1 || parsed.offset !== der.length) {
      return refuse('revocation list could not be parsed');
    }
    list = parsed.result;
  } catch (parseError) {
    return refuse('revocation list could not be parsed');
  }

  let tbs;
  let algorithmOid;
  let signature;
  let thisUpdate = null;
  let nextUpdate = null;
  const revokedSerialNumbers = [];
  try {
    const parts = list.valueBlock.value;
    if (!(list instanceof asn1js.Sequence) || parts.length !== 3) {
      return refuse('revocation list could not be parsed');
    }
    tbs = parts[0];
    algorithmOid = parts[1].valueBlock.value[0].valueBlock.toString();
    signature = toBuffer(parts[2].valueBlock.valueHexView);

    const fields = tbs.valueBlock.value;
    let index = 0;
    if (fields[index] instanceof asn1js.Integer) { index++; }   // version
    const innerAlgorithmOid = fields[index].valueBlock.value[0].valueBlock.toString();
    if (innerAlgorithmOid !== algorithmOid) {
      return refuse('revocation list signature algorithms disagree');
    }
    index++;                                                    // signature algorithm
    index++;                                                    // issuer name
    if (!isTime(fields[index])) {
      return refuse('revocation list could not be parsed');
    }
    thisUpdate = fields[index].toDate();
    index++;
    if (isTime(fields[index])) {
      nextUpdate = fields[index].toDate();
      index++;
    }
    const revoked = fields[index];
    if (revoked instanceof asn1js.Sequence) {
      revoked.valueBlock.value.forEach(function(entry) {
        const serial = entry.valueBlock.value[0];
        revokedSerialNumbers.push(toBuffer(serial.valueBlock.valueHexView).toString('hex').toLowerCase());
      });
    }
  } catch (shapeError) {
    return refuse('revocation list could not be parsed');
  }

  const digest = SIGNATURE_DIGESTS[algorithmOid];
  if (!digest) {
    return refuse('revocation list uses an unsupported signature algorithm (' + algorithmOid + ')');
  }

  const signedBytes = toBuffer(tbs.valueBeforeDecodeView);
  const signedByAnIssuer = issuers.some(function(pem) {
    try {
      return crypto.verify(digest, signedBytes, publicKeyOf(pem), signature);
    } catch (verifyError) {
      return false;
    }
  });
  if (!signedByAnIssuer) {
    return refuse('revocation list signature does not verify against the issuing certificate');
  }

  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  return {
    verified: true,
    revokedSerialNumbers: revokedSerialNumbers,
    thisUpdate: thisUpdate,
    nextUpdate: nextUpdate,
    stale: Boolean(nextUpdate && nowMs > nextUpdate.getTime())
  };
}

// Compare a certificate serial number (hex, as node-forge reports it) with the
// serial numbers from a list, ignoring leading zeros and case.
function serialIsRevoked(serialNumberHex, revokedSerialNumbers) {
  const normalize = function(hex) { return String(hex).toLowerCase().replace(/^0+/, ''); };
  if (typeof serialNumberHex !== 'string' || serialNumberHex.length === 0 || !Array.isArray(revokedSerialNumbers)) {
    return false;
  }
  const wanted = normalize(serialNumberHex);
  return revokedSerialNumbers.some(function(entry) { return normalize(entry) === wanted; });
}

module.exports = { SIGNATURE_DIGESTS, readCrl, serialIsRevoked };
