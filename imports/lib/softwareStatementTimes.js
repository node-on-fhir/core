// imports/lib/softwareStatementTimes.js
//
// iat / exp for a signed software statement or client assertion built in the
// browser (UDAP registration page). UDAP dynamic client registration and
// RFC 7523 both expect a short-lived token: issued now, expiring no more than
// five minutes later. The page used to default to an expiry one year away,
// with iat set to the same future instant.
//
// CommonJS (require + module.exports): loaded by the client bundle and by
// `node --test` (tests/unit/imports/lib/softwareStatementTimes.test.mjs).

const STATEMENT_LIFETIME_SECONDS = 300;

// Fresh values for "now".
function freshStatementTimes(nowSeconds) {
  const now = Math.floor(typeof nowSeconds === 'number' && Number.isFinite(nowSeconds) ? nowSeconds : Date.now() / 1000);
  return { iat: now, exp: now + STATEMENT_LIFETIME_SECONDS };
}

// The values to sign: what the form holds when that is a usable short-lived
// pair, otherwise fresh ones. "Usable" means iat is not in the future, exp is
// still ahead, and exp is no more than five minutes after both iat and now.
function statementTimesToSign(formValues, nowSeconds) {
  const fresh = freshStatementTimes(nowSeconds);
  const now = fresh.iat;
  const iat = parseInt(formValues && formValues.iat, 10);
  const exp = parseInt(formValues && formValues.exp, 10);
  const usable = Number.isFinite(iat) && Number.isFinite(exp)
    && iat <= now
    && exp > now
    && exp - iat <= STATEMENT_LIFETIME_SECONDS
    && exp - now <= STATEMENT_LIFETIME_SECONDS;
  return usable ? { iat: iat, exp: exp } : fresh;
}

module.exports = { STATEMENT_LIFETIME_SECONDS, freshStatementTimes, statementTimesToSign };
