// .claude/skills/remediation-review/scripts/inspectRunCommand.cjs
//
// Reads a `meteor run` / `meteor deploy` command and reports, without booting
// anything: the settings file and its security posture, the workflow packages
// the build will really load, and how many server methods in each package
// declare no access rule.
//
// Usage (the command comes from stdin or a file, never from argv, so that key
// values in it do not land in the process list):
//
//   node .claude/skills/remediation-review/scripts/inspectRunCommand.cjs [--json out.json] < command.txt
//   node .claude/skills/remediation-review/scripts/inspectRunCommand.cjs --command-file command.txt
//
// Secret handling: environment values and settings values are printed only for
// the names listed in SHOWN_ENV / the posture checks below. Everything else is
// reported as a name and a length.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../../../..');
const argv = process.argv.slice(2);
function argValue(flag) { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; }

const SHOWN_ENV = new Set(['EXTRA_WORKFLOWS', 'NODE_ENV', 'TOOL_NODE_FLAGS', 'NODE_OPTIONS', 'ROOT_URL', 'PORT', 'TEST_RUN', 'NOAUTH',
  'NOT_AUTHORIZED_UI_BYPASS', 'ENABLE_SYNTHEA_DB_UTILS', 'USE_MONGO_OBJECTID', 'INITIALIZE_CONSENT_ENGINE', 'INITIALIZE_SEARCH_PARAMETERS',
  'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD', 'METEOR_PROFILE']);
const ADMIN_ROLES = ['admin', 'sysadmin'];
const CLINICIAN_ROLES = ['clinician', 'healthcare practitioner', 'healthcare-practitioner', 'practitioner', 'healthcare provider', 'healthcare-provider'];
// 22 KB URL-encoded has deployed; 65 KB was refused with "414 URI Too Long".
const SETTINGS_ENCODED_WARN = 30000;

// ---------------------------------------------------------------- command
function tokenize(text) {
  const tokens = []; let current = ''; let quote = null; let has = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) { quote = null; }
      else if (c === '\\' && quote === '"' && i + 1 < text.length) { current += text[++i]; }
      else { current += c; }
    } else if (c === '"' || c === "'") { quote = c; has = true; }
    else if (c === '\\' && i + 1 < text.length) { i++; if (text[i] !== '\n') { current += text[i]; has = true; } }
    else if (/\s/.test(c)) { if (has || current) { tokens.push(current); } current = ''; has = false; }
    else { current += c; has = true; }
  }
  if (has || current) { tokens.push(current); }
  return tokens;
}

function parseCommand(text) {
  const tokens = tokenize(text);
  const meteorAt = tokens.findIndex(function(t) { return t === 'meteor' || /\/meteor$/.test(t); });
  const env = {};
  tokens.slice(0, meteorAt < 0 ? tokens.length : meteorAt).forEach(function(t) {
    const m = t.match(/^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/);
    if (m) { env[m[1]] = m[2]; }
  });
  const rest = meteorAt < 0 ? [] : tokens.slice(meteorAt + 1);
  const parsed = { found: meteorAt >= 0, env: env, mode: 'run', settings: null, target: null, flags: [] };
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (t === '--settings' || t === '-s') { parsed.settings = rest[++i]; }
    else if (t.startsWith('--settings=')) { parsed.settings = t.slice('--settings='.length); }
    else if (t.startsWith('-')) { parsed.flags.push(t); if (['--port', '-p', '--extra-packages', '--exclude-archs'].includes(t)) { parsed.flags.push(rest[++i]); } }
    else { positional.push(t); }
  }
  if (['deploy', 'run', 'build', 'test'].includes(positional[0])) { parsed.mode = positional.shift(); }
  if (parsed.mode === 'deploy') { parsed.target = positional[0] || null; }
  return parsed;
}

// ---------------------------------------------------------------- settings
function dig(obj, dotted) { return dotted.split('.').reduce(function(o, k) { return o === null || o === undefined ? undefined : o[k]; }, obj); }

function inspectSettings(relPath, parsed) {
  const out = { path: relPath, exists: false, checks: [], secrets: [], galaxyEnv: [] };
  if (!relPath) { out.problem = 'The command has no --settings file.'; return out; }
  const abs = path.resolve(ROOT, relPath);
  if (!fs.existsSync(abs)) { out.problem = 'Settings file not found: ' + relPath; return out; }
  out.exists = true;
  const raw = fs.readFileSync(abs, 'utf8');
  let settings;
  try { settings = JSON.parse(raw); } catch (error) { out.problem = 'Settings file is not valid JSON: ' + error.message; return out; }
  out.title = dig(settings, 'public.title') || null;
  out.bytes = Buffer.byteLength(raw);
  out.encodedBytes = encodeURIComponent(JSON.stringify(settings)).length;

  function check(key, status, why) {
    const value = dig(settings, key);
    out.checks.push({ key: key, value: value === undefined ? '(absent)' : value, status: status(value), why: why });
  }
  const isProdHost = parsed.mode === 'deploy';
  check('private.compliance.hipaaMode', function(v) { return v === true ? 'ok' : 'change'; },
    'Off or absent: a method with no allow: rule is callable by any signed-in account.');
  check('private.rpc.undeclaredAccess', function(v) { return v === 'deny' ? 'ok' : (v === undefined ? 'note' : (v === 'authenticated' ? 'change' : 'change')); },
    "Only the exact string 'deny' fails closed; any other value behaves as 'authenticated'.");
  check('private.accounts.defaultRole', function(v) {
    const roles = [].concat(v || []);
    if (roles.some(function(r) { return ADMIN_ROLES.includes(r); })) { return 'critical'; }
    if (roles.some(function(r) { return CLINICIAN_ROLES.includes(r); })) { return 'change'; }
    return 'ok';
  }, 'Roles given to every self-registered account. An administrator role here is critical; a clinician role gives every sign-up clinician access.');
  check('private.chronicle.singleUserWorkstation', function(v) { return v === true ? 'critical' : 'ok'; },
    'True grants sysadmin to every account at startup and at each sign-in. Desktop only.');
  check('private.accessControl.practitionerFullAccess', function(v) { return v === false ? 'ok' : 'note'; },
    'Absent or true: clinician roles read every patient, and per-patient binds do nothing for them.');
  check('private.cors.allowedOrigins', function(v) { return Array.isArray(v) && v.length && !v.includes('*') ? 'ok' : 'change'; },
    'Absent: every origin is allowed (Access-Control-Allow-Origin: *).');
  ['allowEval', 'allowInlineScripts'].forEach(function(k) {
    check('private.cors.browserPolicy.' + k, function(v) { return v === false ? 'ok' : 'change'; }, "Absent or true keeps 'unsafe-" + (k === 'allowEval' ? 'eval' : 'inline') + "' in script-src.");
  });
  check('private.cors.browserPolicy.restrictConnect', function(v) { return v === true ? 'ok' : 'change'; }, 'Absent: connect-src is unrestricted.');
  check('private.browserPolicy', function(v) { return v === undefined ? 'ok' : 'note'; },
    'Legacy location. Still honoured; the three switches above can live here or under private.cors.browserPolicy.');
  if (out.checks[out.checks.length - 1].value !== '(absent)') { out.checks[out.checks.length - 1].value = 'keys: ' + Object.keys(dig(settings, 'private.browserPolicy')).join(', '); }
  check('private.fhir.disableOauth', function(v) { return v === true ? 'critical' : 'ok'; }, 'True turns off FHIR API authentication.');
  check('private.fhir.disableAccessControl', function(v) { return v === true ? 'critical' : 'ok'; }, 'True turns off FHIR access control.');
  check('private.accessControl.enableBasicAuth', function(v) { return v === true ? 'change' : 'ok'; }, 'Basic auth on the FHIR API.');
  check('private.debug', function(v) { return v === true && isProdHost ? 'note' : 'ok'; }, 'Debug flag on a hosted deployment.');
  check('public.environment', function(v) { return 'note'; }, "'production' also turns off the legacy test.* methods on non-production builds.");

  // the top-level key is the literal string "galaxy.meteor.com", so dig() cannot walk it
  const galaxyEnv = (settings['galaxy.meteor.com'] || {}).env || {};
  Object.keys(galaxyEnv).forEach(function(name) {
    const shown = SHOWN_ENV.has(name);
    out.galaxyEnv.push({ name: name, value: shown ? String(galaxyEnv[name]) : '(hidden, ' + String(galaxyEnv[name]).length + ' chars)' });
  });
  out.rootUrl = galaxyEnv.ROOT_URL || null;
  if (parsed.target && out.rootUrl && !out.rootUrl.includes(parsed.target)) {
    out.rootUrlMismatch = 'ROOT_URL in the settings is ' + out.rootUrl + ' but the deploy target is ' + parsed.target + '.';
  }

  (function walk(node, trail) {
    if (!node || typeof node !== 'object') { return; }
    Object.keys(node).forEach(function(key) {
      const value = node[key]; const here = trail.concat(key);
      if (typeof value === 'string' && value.length > 0 && /secret|token|password|passphrase|apikey|api_key|privatekey|accesskey|(^|[^a-z])auth$|(^|\.)key$/i.test(key)) {
        out.secrets.push({ key: here.join('.'), length: value.length });
      } else if (value && typeof value === 'object' && !Array.isArray(value)) { walk(value, here); }
    });
  })(settings, []);
  return out;
}

// ---------------------------------------------------------------- packages
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { return null; } }

function resolvePackage(name) {
  try { require.resolve(name, { paths: [ROOT] }); } catch (error) {
    // exports maps can hide the root entry; fall back to the package.json
    try { require.resolve(name + '/package.json', { paths: [ROOT] }); } catch (inner) {
      const direct = path.join(ROOT, 'node_modules', name);
      if (!fs.existsSync(direct)) { return null; }
    }
  }
  try { return fs.realpathSync(path.join(ROOT, 'node_modules', name)); } catch (error) { return null; }
}

function gitState(dir) {
  if (!fs.existsSync(path.join(dir, '.git'))) { return null; }
  try {
    const head = execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).split('\n').filter(Boolean).length;
    return { head: head, dirtyFiles: dirty };
  } catch (error) { return { head: '(git failed)', dirtyFiles: null }; }
}

function inspectPackages(parsed) {
  const manifest = readJson(path.join(ROOT, 'workflows/workflows.json')) || { workflows: [] };
  const manifestByName = {};
  (manifest.workflows || []).forEach(function(w) { manifestByName[w.package] = w; });
  const rows = []; const seen = {};
  function add(rawToken, source) {
    const name = rawToken.trim();
    const row = { token: rawToken, name: name, source: source, problems: [] };
    if (!name) { return; }
    if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) { row.problems.push('not a valid package name'); }
    if (seen[name]) { row.problems.push('listed more than once'); row.duplicate = true; }
    seen[name] = true;
    const dir = row.duplicate ? null : resolvePackage(name);
    row.loads = !!dir && !row.problems.includes('not a valid package name');
    if (!dir && !row.duplicate) { row.problems.push('not installed: the workflow parser skips it'); }
    if (dir) {
      row.dir = path.relative(ROOT, dir);
      const own = readJson(path.join(dir, 'workflow.json')) || {};
      const fromManifest = manifestByName[name] && manifestByName[name].serverEntry;
      row.serverEntry = fromManifest || own.serverEntry || './server/methods';
      row.serverEntrySource = fromManifest ? 'manifest' : (own.serverEntry ? 'workflow.json' : 'default');
      if (row.serverEntrySource === 'default') { row.problems.push('no serverEntry declared: falls back to ./server/methods (publications, cron and collections are skipped)'); }
      if (row.dir.startsWith('extensions/')) {
        row.git = gitState(dir);
        if (row.git && row.git.dirtyFiles) { row.problems.push('nested repository has ' + row.git.dirtyFiles + ' uncommitted file(s): the build uses them, other checkouts do not'); }
      }
    }
    rows.push(row);
  }
  (manifest.workflows || []).filter(function(w) { return w.enabled !== false; }).forEach(function(w) { add(w.package, 'manifest'); });
  String(parsed.env.EXTRA_WORKFLOWS || '').split(',').forEach(function(token) { add(token, 'EXTRA_WORKFLOWS'); });
  return rows;
}

// ---------------------------------------------------------------- method declarations (static)
const SKIP_DIRS = new Set(['node_modules', 'deprecated', 'graphify-out', 'neon', '.meteor', '.git', '.claude', 'dist', 'build', '.build', 'bundle', 'styles', 'tests', 'test', '__tests__', 'release', 'out', 'public', 'private', 'client', 'ui']);
function listFiles(dir, acc) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { return acc; }
  entries.forEach(function(entry) {
    if (entry.isSymbolicLink()) { return; }
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) { listFiles(p, acc); } }
    else if (/\.(js|mjs|cjs)$/.test(entry.name) && !/\.test\.|\.min\./.test(entry.name)) { acc.push(p); }
  });
  return acc;
}
function skipString(s, i) {
  const q = s[i]; i++;
  while (i < s.length) {
    if (s[i] === '\\') { i += 2; continue; }
    if (q === '`' && s[i] === '$' && s[i + 1] === '{') { i = matchBracket(s, i + 1); continue; }
    if (s[i] === q) { return i + 1; }
    i++;
  }
  return i;
}
function skipTrivia(s, i) {
  if (s[i] === '/' && s[i + 1] === '/') { const n = s.indexOf('\n', i); return n < 0 ? s.length : n; }
  if (s[i] === '/' && s[i + 1] === '*') { const n = s.indexOf('*/', i); return n < 0 ? s.length : n + 2; }
  return -1;
}
function matchBracket(s, i) {
  let depth = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(s, i); continue; }
    const t = skipTrivia(s, i); if (t >= 0) { i = t; continue; }
    if (c === '(' || c === '{' || c === '[') { depth++; }
    else if (c === ')' || c === '}' || c === ']') { depth--; if (depth === 0) { return i + 1; } }
    i++;
  }
  return i;
}
function splitTopLevel(inner) {
  const parts = []; let start = 0; let i = 0;
  while (i < inner.length) {
    const c = inner[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(inner, i); continue; }
    const t = skipTrivia(inner, i); if (t >= 0) { i = t; continue; }
    if (c === '(' || c === '{' || c === '[') { i = matchBracket(inner, i); continue; }
    if (c === ',') { parts.push(inner.slice(start, i)); start = i + 1; }
    i++;
  }
  parts.push(inner.slice(start));
  return parts;
}
function topKeys(objectText) {
  const keys = {};
  splitTopLevel(objectText.slice(1, objectText.length - 1)).forEach(function(seg) {
    seg = seg.replace(/\/\/[^\n]*\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (!seg) { return; }
    if (seg.startsWith('...')) { keys['...'] = true; return; }
    const m = seg.match(/^['"]?([A-Za-z_$][\w$]*)['"]?\s*:\s*([\s\S]*)$/);
    if (m) { keys[m[1]] = m[2].trim(); }
  });
  return keys;
}
function scanMethods(dirs) {
  const tally = { total: 0, undeclared: 0, undeclaredPhi: 0, anonymousNoAllow: 0, unreadable: 0, publications: 0, legacyMethods: 0, undeclaredNames: [] };
  const files = [];
  dirs.forEach(function(d) { listFiles(d, files); });
  files.forEach(function(file) {
    const src = fs.readFileSync(file, 'utf8');
    tally.publications += (src.match(/\bMeteor\s*\.\s*publish\s*\(/g) || []).length;
    tally.legacyMethods += (src.match(/\bMeteor\s*\.\s*methods\s*\(/g) || []).length;
    if (path.relative(ROOT, file) === 'imports/lib/ServerMethods.js') { return; }
    for (const m of src.matchAll(/\bServerMethods\s*\.\s*define\s*\(/g)) {
      const lineStart = src.lastIndexOf('\n', m.index) + 1;
      if (/^\s*(\/\/|\*)|\/\//.test(src.slice(lineStart, m.index))) { continue; }
      const open = m.index + m[0].length - 1;
      const end = matchBracket(src, open);
      const args = splitTopLevel(src.slice(open + 1, end - 1));
      const name = (args[0] || '').trim().replace(/^['"`]|['"`]$/g, '');
      const options = (args[1] || '').trim();
      tally.total++;
      if (!options.startsWith('{')) { tally.unreadable++; continue; }
      const keys = topKeys(options);
      if (keys['...']) { tally.unreadable++; continue; }
      if ('allow' in keys) { continue; }
      if (keys.requireAuth && /^false\b/.test(keys.requireAuth)) { tally.anonymousNoAllow++; continue; }
      tally.undeclared++;
      if (keys.phi && /^true\b/.test(keys.phi)) { tally.undeclaredPhi++; }
      if (tally.undeclaredNames.length < 40) { tally.undeclaredNames.push(name); }
    }
  });
  return tally;
}

// ---------------------------------------------------------------- main
function readInput() {
  const file = argValue('--command-file');
  if (file) { return fs.readFileSync(file, 'utf8'); }
  if (process.stdin.isTTY) { console.error('Pipe the run command on stdin, or pass --command-file <path>.'); process.exit(2); }
  return fs.readFileSync(0, 'utf8');
}

const parsed = parseCommand(readInput());
if (!parsed.found) { console.error('No `meteor` invocation found in the command.'); process.exit(2); }

const envReport = Object.keys(parsed.env).map(function(name) {
  return { name: name, value: SHOWN_ENV.has(name) ? parsed.env[name] : '(hidden, ' + parsed.env[name].length + ' chars)', hidden: !SHOWN_ENV.has(name) };
});
const settings = inspectSettings(parsed.settings, parsed);
const packages = inspectPackages(parsed);
packages.forEach(function(row) { if (row.loads && row.dir) { row.methods = scanMethods([path.join(ROOT, row.dir)]); } });
const core = scanMethods([path.join(ROOT, 'imports'), path.join(ROOT, 'server')]);

const report = { mode: parsed.mode, target: parsed.target, flags: parsed.flags, env: envReport, settings: settings, packages: packages, core: core };
const jsonOut = argValue('--json');
if (jsonOut) { fs.writeFileSync(jsonOut, JSON.stringify(report, null, 1)); }

function pad(s, n) { s = String(s); return s.length >= n ? s : s + ' '.repeat(n - s.length); }
const lines = [];
lines.push('RUN COMMAND');
lines.push('  mode: meteor ' + parsed.mode + (parsed.target ? '  →  ' + parsed.target : '') + (parsed.flags.length ? '   flags: ' + parsed.flags.join(' ') : ''));
envReport.forEach(function(e) { if (e.name !== 'EXTRA_WORKFLOWS') { lines.push('  env ' + pad(e.name, 34) + e.value); } });
if (envReport.some(function(e) { return e.hidden; })) {
  lines.push('  note: hidden values were typed on a command line. Shell variables on `meteor deploy` reach the local build only;');
  lines.push('        the hosted container gets its environment from galaxy.meteor.com.env in the settings file.');
}
if (parsed.mode !== 'build' && !parsed.env.TOOL_NODE_FLAGS && parsed.mode === 'deploy') { lines.push('  note: TOOL_NODE_FLAGS is not set (the deploy build can run out of heap).'); }
lines.push('');
lines.push('SETTINGS FILE  ' + (settings.path || '(none)') + (settings.title ? '   "' + settings.title + '"' : ''));
if (settings.problem) { lines.push('  PROBLEM: ' + settings.problem); }
if (settings.exists && !settings.problem) {
  lines.push('  size: ' + settings.bytes + ' bytes on disk, ' + settings.encodedBytes + ' URL-encoded' + (parsed.mode === 'deploy' && settings.encodedBytes > SETTINGS_ENCODED_WARN ? '   ← likely "414 URI Too Long" on deploy' : ''));
  if (settings.rootUrlMismatch) { lines.push('  note: ' + settings.rootUrlMismatch); }
  settings.checks.forEach(function(c) { lines.push('  ' + pad('[' + c.status + ']', 11) + pad(c.key, 48) + JSON.stringify(c.value)); });
  lines.push('  hosted environment (galaxy.meteor.com.env):');
  settings.galaxyEnv.forEach(function(e) { lines.push('    ' + pad(e.name, 34) + e.value); });
  lines.push('  secret-bearing keys (lengths only): ' + (settings.secrets.map(function(s) { return s.key + ' (' + s.length + ')'; }).join(', ') || 'none found'));
}
lines.push('');
const loading = packages.filter(function(p) { return p.loads; });
lines.push('WORKFLOW PACKAGES  ' + packages.length + ' listed, ' + loading.length + ' will load');
lines.push('  ' + pad('package', 44) + pad('from', 16) + pad('dir', 36) + pad('methods', 9) + pad('undecl', 8) + pad('PHI', 5) + pad('anon', 6) + 'pubs');
packages.forEach(function(p) {
  const m = p.methods || {};
  lines.push('  ' + pad((p.loads ? '' : '✗ ') + p.name, 44) + pad(p.source, 16) + pad(p.dir || '-', 36) + pad(m.total === undefined ? '-' : m.total, 9) + pad(m.undeclared === undefined ? '-' : m.undeclared, 8) + pad(m.undeclaredPhi === undefined ? '-' : m.undeclaredPhi, 5) + pad(m.anonymousNoAllow === undefined ? '-' : m.anonymousNoAllow, 6) + (m.publications === undefined ? '-' : m.publications));
  p.problems.forEach(function(problem) { lines.push('      ! ' + problem); });
  if (p.git) { lines.push('      nested repo HEAD ' + p.git.head + (p.git.dirtyFiles ? ', ' + p.git.dirtyFiles + ' uncommitted' : ', clean')); }
});
lines.push('  ' + pad('core (imports/, server/)', 96) + pad(core.total, 9) + pad(core.undeclared, 8) + pad(core.undeclaredPhi, 5) + pad(core.anonymousNoAllow, 6) + core.publications);
lines.push('  columns: undecl = no allow:, sign-in required · PHI = of those, phi:true · anon = requireAuth:false and no allow: · pubs = Meteor.publish calls');
lines.push('  static counts from source text; the boot log line "RPC method access inventory" is the authority for what is registered.');
console.log(lines.join('\n'));
