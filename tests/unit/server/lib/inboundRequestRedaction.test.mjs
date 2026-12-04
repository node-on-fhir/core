// tests/unit/server/lib/inboundRequestRedaction.test.mjs
//
// Records written to InboundRequests carry no credentials.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  REDACTED,
  isSensitiveField,
  redactUrl,
  redactBody,
  redactInboundRequest
} = require('../../../../server/lib/inboundRequestRedaction.js');

const SECRETS = ['S3CRET-VALUE', 'eyJhbGciOiJSUzI1NiJ9.payload.sig', 'AUTHCODE123', 'hunter2', 'REFRESH-456', 'VERIFIER-789'];

function assertNoSecrets(record) {
  const text = JSON.stringify(record);
  for (const secret of SECRETS) {
    assert.equal(text.includes(secret), false, 'record still contains ' + secret);
  }
}

test('token request: headers, form body and query are scrubbed', function() {
  const request = {
    method: 'POST',
    url: '/oauth/token?code=AUTHCODE123&state=abc',
    originalUrl: '/oauth/token?code=AUTHCODE123&state=abc',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic S3CRET-VALUE',
      cookie: 'meteor_login_token=S3CRET-VALUE',
      'user-agent': 'inferno'
    },
    query: { code: 'AUTHCODE123', state: 'abc' },
    body: {
      grant_type: 'authorization_code',
      code: 'AUTHCODE123',
      code_verifier: 'VERIFIER-789',
      client_id: 'my-client',
      client_secret: 'S3CRET-VALUE',
      client_assertion: 'eyJhbGciOiJSUzI1NiJ9.payload.sig',
      refresh_token: 'REFRESH-456',
      redirect_uri: 'https://app.example/cb'
    }
  };
  const record = redactInboundRequest(request);
  assertNoSecrets(record);
  assert.equal(record.method, 'POST');
  assert.equal(record.url, '/oauth/token?code=' + REDACTED + '&state=abc');
  assert.equal(record.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(record.headers['user-agent'], 'inferno');
  assert.equal(record.headers.Authorization, REDACTED);
  assert.equal(record.body.grant_type, 'authorization_code');
  assert.equal(record.body.client_id, 'my-client');
  assert.equal(record.body.redirect_uri, 'https://app.example/cb');
  assert.equal(record.body.client_secret, REDACTED);
  assert.equal(record.query.state, 'abc');
});

test('the request object is not changed', function() {
  const request = { headers: { authorization: 'Bearer S3CRET-VALUE' }, body: { password: 'hunter2', nested: { access_token: 'S3CRET-VALUE' } } };
  const before = JSON.stringify(request);
  redactInboundRequest(request);
  assert.equal(JSON.stringify(request), before);
});

test('nested and array values are scrubbed', function() {
  const record = redactInboundRequest({
    body: {
      resourceType: 'Parameters',
      parameter: [{ name: 'x', credentials: { password: 'hunter2' } }, { id_token: 'eyJhbGciOiJSUzI1NiJ9.payload.sig' }],
      privateKeyPem: 'S3CRET-VALUE',
      software_statement: 'eyJhbGciOiJSUzI1NiJ9.payload.sig'
    }
  });
  assertNoSecrets(record);
  assert.equal(record.body.resourceType, 'Parameters');
  assert.equal(record.body.parameter[0].name, 'x');
});

test('string bodies', async function(t) {
  await t.test('form-encoded text keeps safe pairs', function() {
    const body = redactBody('grant_type=client_credentials&client_secret=S3CRET-VALUE&scope=system%2F*.read');
    assert.equal(body, 'grant_type=client_credentials&client_secret=' + REDACTED + '&scope=system%2F*.read');
  });

  await t.test('JSON text is parsed and scrubbed', function() {
    const body = redactBody('{"username":"amy","password":"hunter2"}');
    assert.deepEqual(JSON.parse(body), { username: 'amy', password: REDACTED });
  });

  await t.test('a bare token or anything unrecognised is replaced whole', function() {
    assert.equal(redactBody('eyJhbGciOiJSUzI1NiJ9.payload.sig'), REDACTED);
    assert.equal(redactBody('{"broken json": S3CRET-VALUE'), REDACTED);
  });

  await t.test('empty stays empty; a Buffer is replaced', function() {
    assert.equal(redactBody(''), '');
    assert.equal(redactBody(Buffer.from('S3CRET-VALUE')), REDACTED);
  });
});

test('redactUrl', function() {
  assert.equal(redactUrl('/baseR4/Patient?name=smith&_count=5'), '/baseR4/Patient?name=smith&_count=5');
  assert.equal(redactUrl('/cb?access_token=S3CRET-VALUE&x=1'), '/cb?access_token=' + REDACTED + '&x=1');
  assert.equal(redactUrl('/no-query'), '/no-query');
  assert.equal(redactUrl(undefined), undefined);
});

test('isSensitiveField', function() {
  for (const name of ['client_secret', 'password', 'passwd', 'access_token', 'refresh_token', 'id_token', 'token', 'client_assertion', 'code', 'code_verifier', 'privateKey', 'private_key', 'apiKey', 'api_key', 'Authorization']) {
    assert.equal(isSensitiveField(name), true, name);
  }
  for (const name of ['grant_type', 'client_id', 'scope', 'state', 'redirect_uri', 'code_challenge_method', 'resourceType', 'codeSystem', 'postalCode']) {
    assert.equal(isSensitiveField(name), false, name);
  }
});

test('missing or odd input does not throw', function() {
  assert.deepEqual(redactInboundRequest(undefined), {});
  assert.deepEqual(redactInboundRequest({ method: 'GET' }), { method: 'GET' });
  const deep = {}; let cursor = deep;
  for (let i = 0; i < 20; i++) { cursor.next = {}; cursor = cursor.next; }
  cursor.password = 'hunter2';
  assertNoSecrets(redactInboundRequest({ body: deep }));
});
