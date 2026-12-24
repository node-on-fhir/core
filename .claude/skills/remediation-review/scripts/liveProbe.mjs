// .claude/skills/remediation-review/scripts/liveProbe.mjs
//
// Read-only live checks against a locally booted instance (never a hosted one).
// Usage: node .claude/skills/remediation-review/scripts/liveProbe.mjs [otherPatientMongoId]
//   BASE_URL overrides http://localhost:3000. Mints only the two dtw-review-* fixture accounts.
// Add a probe per new finding; keep every probe a refusal check or a limit:1 read.
// Values from PHI records are never printed: only counts, field names, verdicts.
import { rpcEnvelope, rpcCall } from '../../../../tests/rpc/lib/rpcClient.mjs';
import { ddpCall, ddpSubscribe } from '../../../../tests/rpc/lib/ddpClient.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE)) { console.error('liveProbe only runs against a local instance.'); process.exit(2); }
const out = [];
function line(id, what, verdict, detail) { out.push({ id, what, verdict, detail }); }

function shape(value) {
  if (value === null || value === undefined) { return String(value); }
  if (Array.isArray(value)) { return 'array(' + value.length + ')' + (value[0] && typeof value[0] === 'object' ? ' keys:' + Object.keys(value[0]).slice(0, 12).join(',') : ''); }
  if (typeof value === 'object') {
    const parts = [];
    for (const key of Object.keys(value).slice(0, 14)) {
      const v = value[key];
      if (Array.isArray(v)) { parts.push(key + ':array(' + v.length + ')'); }
      else if (v && typeof v === 'object') { parts.push(key + ':{' + Object.keys(v).slice(0, 6).join(',') + '}'); }
      else if (typeof v === 'number' || typeof v === 'boolean') { parts.push(key + ':' + v); }
      else { parts.push(key + ':<' + typeof v + '>'); }
    }
    return '{' + parts.join(' ') + '}';
  }
  return '<' + typeof value + '>';
}

async function call(id, what, method, params, token, expectRefused) {
  let env;
  try { env = await rpcEnvelope(method, params, { token, timeoutMs: 20000 }); }
  catch (e) { line(id, what, 'TRANSPORT-ERROR', String(e.message)); return null; }
  if (env.error) {
    const msg = String(env.error.message || '').slice(0, 150);
    line(id, what, expectRefused ? 'refused (expected)' : 'REFUSED (unexpected)', 'http ' + env.status + ' · ' + env.error.code + ' · ' + msg);
  } else {
    line(id, what, expectRefused ? 'ALLOWED (UNEXPECTED)' : 'allowed (expected)', shape(env.result));
  }
  return env;
}

async function mint(username, roles) {
  const r = await rpcCall('rpcTest.mintLoginToken', { username, roles });
  return r.token;
}

const patientTok = await mint('dtw-review-patient', ['patient']);
const clinTok = await mint('dtw-review-clinician', ['healthcare practitioner']);
const otherPatientId = process.argv[2] || 'nonexistent-id';

// --- discovery
const disc = await rpcCall('rpc.discover');
const names = disc.methods.map(function(m) { return m.name; });
line('D0', 'rpc.discover method count', 'info', String(names.length) + ' methods; rpcTest.*=' + names.filter(function(n) { return n.startsWith('rpcTest.'); }).length + ' test.*=' + names.filter(function(n) { return n.startsWith('test.'); }).length + ' synthea*=' + names.filter(function(n) { return /synthea/i.test(n); }).length);

// --- CC3-1 bulk export
await call('E1', 'anon exportData.fetchCollection(Patients)', 'exportData.fetchCollection', { collectionName: 'Patients', limit: 1 }, null, true);
await call('E2', 'patient exportData.fetchCollection(Patients)', 'exportData.fetchCollection', { collectionName: 'Patients', limit: 1 }, patientTok, true);
await call('E3', 'patient exportData.fetchCollection(CodeSystems)', 'exportData.fetchCollection', { collectionName: 'CodeSystems', limit: 1 }, patientTok, true);
for (const c of ['Patients', 'ServerConfiguration', 'users', 'Meteor.users', 'OAuthClients', 'AuditEvents', 'DocumentReferences', 'Media', 'RelatedPersons', 'Coverages', 'patients', '__proto__', 'constructor']) {
  await call('E4', 'clinician exportData.fetchCollection(' + c + ')', 'exportData.fetchCollection', { collectionName: c, limit: 1 }, clinTok, true);
}
await call('E5', 'clinician exportData.fetchCollection(CodeSystems)', 'exportData.fetchCollection', { collectionName: 'CodeSystems', limit: 1 }, clinTok, false);
// Practitioners is on the export allowlist by design (staff directory, not patient data).
await call('E5', 'clinician exportData.fetchCollection(Practitioners)', 'exportData.fetchCollection', { collectionName: 'Practitioners', limit: 1 }, clinTok, false);
await call('E6', 'patient ccdaExport.generateCCDA(other patient)', 'ccdaExport.generateCCDA', { patientId: otherPatientId }, patientTok, true);
await call('E7', 'patient ccdaExport.getPatientDocuments(other patient)', 'ccdaExport.getPatientDocuments', { patientId: otherPatientId }, patientTok, true);
await call('E8', 'anon ccdaExport.generateCCDA', 'ccdaExport.generateCCDA', { patientId: otherPatientId }, null, true);

// --- publications (DDP)
async function sub(id, what, name, params, token, expectEmpty) {
  try {
    const r = await ddpSubscribe(name, params, { loginToken: token });
    const cols = {};
    r.docs.forEach(function(d) { cols[d.collection] = (cols[d.collection] || 0) + 1; });
    // The subscriber's own account document arrives with the login, not from the publication.
    const n = r.docs.filter(function(d) { return d.collection !== 'users'; }).length;
    line(id, what, (n === 0) === expectEmpty ? (n === 0 ? 'no documents (expected)' : 'documents (expected)') : (n === 0 ? 'EMPTY (unexpected)' : 'DOCUMENTS RETURNED (UNEXPECTED)'), 'docs=' + n + ' ' + JSON.stringify(cols) + (r.error ? ' error=' + String(r.error.reason || r.error.error).slice(0, 100) : ''));
  } catch (e) { line(id, what, 'TRANSPORT-ERROR', String(e.message)); }
}
await sub('P1', 'anon sub orbitalCareTeams.forSubject', 'orbitalCareTeams.forSubject', ['Patient', otherPatientId], null, true);
await sub('P2', 'patient sub clinical-documents.all', 'clinical-documents.all', [], patientTok, true);
await sub('P3', 'anon sub clinical-documents.all', 'clinical-documents.all', [], null, true);
await sub('P4', 'patient sub document-revisions.byIdentifier', 'document-revisions.byIdentifier', [''], patientTok, true);
for (const p of ['Patients', 'patients', 'Observations', 'Conditions', 'Encounters', 'users', 'AuditEvents', 'DocumentReferences']) {
  await sub('P5', 'anon sub ' + p, p, [], null, true);
  await sub('P6', 'patient sub ' + p, p, [], patientTok, true);
}

// --- pass-2 regressions
// A patient may call this; what matters is that it returns no other people. array(0) on an empty database is inconclusive.
await call('R1', 'patient careTeams.searchPeople (expect array(0))', 'careTeams.searchPeople', { searchText: 'a' }, patientTok, false);
await call('R2', 'patient patients.update(operator modifier, nonexistent id)', 'patients.update', { _id: 'review-nonexistent', selector: {}, modifier: { $set: { 'name.0.family': 'x' } }, patient: { $where: '1' } }, patientTok, true);
await call('R3', 'anon patientMatching idiMatch', 'patientMatching.idiMatch', { resource: { resourceType: 'Patient' } }, null, true);
await call('R4', 'patient admin-tools executeMethod', 'adminTools.executeMethod', { methodName: 'exportData.fetchCollection', params: { collectionName: 'Patients' } }, patientTok, true);

// --- CC3-3 anonymous methods (refusal-only probes; no clinician calls that would write)
await call('A1', 'anon rfc7523.makeFhirRequest', 'rfc7523.makeFhirRequest', { url: 'http://127.0.0.1:3001/' }, null, true);
await call('A2', 'patient rfc7523.makeFhirRequest → loopback', 'rfc7523.makeFhirRequest', { url: 'http://127.0.0.1:3001/', fhirServerUrl: 'http://127.0.0.1:3001/' }, patientTok, true);
await call('A3', 'anon ePrescribing.receiveMessage', 'ePrescribing.receiveMessage', { xml: '<x/>' }, null, true);
await call('A4', 'patient ePrescribing.receiveMessage', 'ePrescribing.receiveMessage', { xml: '<x/>' }, patientTok, true);
await call('A5', 'patient ePrescribing.getPatientPrescriptions(other patient)', 'ePrescribing.getPatientPrescriptions', { patientId: otherPatientId }, patientTok, true);

// --- the deny default: an undeclared method must refuse a signed-in caller when private.rpc.undeclaredAccess is 'deny'
await call('F1', 'patient rpcTest.guarded (undeclared; refused only under deny)', 'rpcTest.guarded', {}, patientTok, true);

// --- same decision over DDP as over HTTP
try {
  const d = await ddpCall('exportData.fetchCollection', { collectionName: 'Patients', limit: 1 }, { loginToken: patientTok });
  line('T1', 'DDP patient exportData.fetchCollection(Patients)', d.error ? 'refused (expected)' : 'ALLOWED (UNEXPECTED)', d.error ? String(d.error.reason || d.error.error).slice(0, 120) : shape(d.result));
  const d2 = await ddpCall('exportData.fetchCollection', { collectionName: 'Patients', limit: 1 }, {});
  line('T2', 'DDP anon exportData.fetchCollection(Patients)', d2.error ? 'refused (expected)' : 'ALLOWED (UNEXPECTED)', d2.error ? String(d2.error.reason || d2.error.error).slice(0, 120) : shape(d2.result));
} catch (e) { line('T1', 'DDP parity', 'TRANSPORT-ERROR', String(e.message)); }

// --- HTTP surface
async function http(id, what, path, init) {
  try {
    const res = await fetch(BASE + path, init || {});
    const h = function(k) { const v = res.headers.get(k); return v ? k + '=' + v.slice(0, 260) : k + '=(none)'; };
    line(id, what, 'http ' + res.status, [h('content-security-policy'), h('access-control-allow-origin'), h('access-control-allow-credentials')].join(' | '));
    return res;
  } catch (e) { line(id, what, 'TRANSPORT-ERROR', String(e.message)); return null; }
}
await http('H1', 'anon GET /baseR4/Patient', '/baseR4/Patient?_count=1');
await http('H2', 'GET / (CSP)', '/');
await http('H3', 'GET /baseR4/metadata with foreign Origin', '/baseR4/metadata', { headers: { Origin: 'https://evil.example' } });
await http('H4', 'OPTIONS /api/rpc foreign Origin', '/api/rpc', { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
await http('H5', 'POST /mcp', '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
await http('H6', 'anon GET /baseR4/$export', '/baseR4/$export');

for (const r of out) { console.log([r.id, r.what, r.verdict, r.detail].join('  ‖  ')); }
