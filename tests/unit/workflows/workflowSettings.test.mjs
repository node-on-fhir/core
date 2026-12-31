// tests/unit/workflows/workflowSettings.test.mjs
//
// The workflow list a build reads from the Meteor settings file, and how the
// build finds that file.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.resolve(__dirname, '../../../workflows/workflowSettings.js');
const settings = require(modulePath);

const ROOT = path.resolve('/project/root');

function tempSettings(t, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wfsettings-test-'));
  t.after(function() { fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

// ------------------------------------------------------------ command lines

test('the --settings value is read in both forms, quoted or not', function() {
  assert.equal(settings.settingsArgument('meteor run --settings settings/a.json'), 'settings/a.json');
  assert.equal(settings.settingsArgument('meteor run --settings=settings/a.json --port 3000'), 'settings/a.json');
  assert.equal(settings.settingsArgument('meteor run --settings "my settings/a b.json"'), 'my settings/a b.json');
  assert.equal(settings.settingsArgument("meteor run --settings='my settings/a.json'"), 'my settings/a.json');
  assert.equal(settings.settingsArgument('node "C:\\Program Files\\meteor\\tools\\index.js" run --settings C:\\app\\s.json'), 'C:\\app\\s.json');
});

test('a command line without a usable --settings value gives nothing', function() {
  for (const line of ['meteor run', 'meteor run --settings', 'meteor run --settings --port 3000', 'meteor run --settings=', 'meteor run --mobile-settings m.json', '', undefined, null, 42]) {
    assert.equal(settings.settingsArgument(line), null, String(line));
  }
});

// ---------------------------------------------------------- finding the file

test('METEOR_SETTINGS_FILE names the file, before any process lookup', function() {
  const found = settings.findSettingsPath({
    env: { METEOR_SETTINGS_FILE: 'settings/named.json' },
    ancestorCommandLines: ['meteor run --settings settings/other.json'],
    projectRoot: ROOT
  });
  assert.deepEqual(found, { path: path.join(ROOT, 'settings/named.json'), source: 'variable' });
});

test('an absolute METEOR_SETTINGS_FILE is used as given', function() {
  const absolute = path.resolve('/elsewhere/s.json');
  assert.equal(settings.findSettingsPath({ env: { METEOR_SETTINGS_FILE: absolute }, projectRoot: ROOT }).path, absolute);
});

test('without the variable, the nearest meteor command line supplies the path', function() {
  const found = settings.findSettingsPath({
    env: {},
    ancestorCommandLines: [
      'node /app/node_modules/.bin/rspack serve --config x',
      'sh -c npx rspack serve',
      'node /Users/me/.meteor/tools/index.js run --settings extensions/app/settings.json',
      'npm run start --settings ignored.json'
    ],
    projectRoot: ROOT
  });
  assert.deepEqual(found, { path: path.join(ROOT, 'extensions/app/settings.json'), source: 'ancestor' });
});

test('a --settings flag on a command that is not meteor is ignored', function() {
  const found = settings.findSettingsPath({
    env: {},
    ancestorCommandLines: ['some-tool --settings tool.json', 'bash'],
    projectRoot: ROOT
  });
  assert.deepEqual(found, { path: null, source: null });
});

test('nothing to go on gives no path', function() {
  for (const input of [undefined, {}, { env: {} }, { env: { METEOR_SETTINGS_FILE: '   ' } }, { env: {}, ancestorCommandLines: 'meteor run --settings x.json' }]) {
    assert.deepEqual(settings.findSettingsPath(input), { path: null, source: null });
  }
});

// ------------------------------------------------------------- the list

test('private.workflows is read as a list of package names, each once', function() {
  const parsed = settings.workflowsFromSettings({
    private: { workflows: ['@orbital/chronicle', ' @node-on-fhir/us-core ', 'plain-package', '@orbital/chronicle'] }
  });
  assert.deepEqual(parsed, { workflows: ['@orbital/chronicle', '@node-on-fhir/us-core', 'plain-package'], problems: [] });
});

test('settings without a list are not a problem', function() {
  for (const value of [undefined, null, {}, { private: {} }, { private: { workflows: null } }, { public: { workflows: ['@a/b'] } }]) {
    assert.deepEqual(settings.workflowsFromSettings(value), { workflows: [], problems: [] }, JSON.stringify(value));
  }
});

test('an entry that is not a package name is reported, not dropped quietly', function() {
  const parsed = settings.workflowsFromSettings({
    private: { workflows: ['@orbital/chronicle', '/@orbital/readiness', '', 7, '@orbital/two words', '../escape', '@orbital/'] }
  });
  assert.deepEqual(parsed.workflows, ['@orbital/chronicle']);
  assert.equal(parsed.problems.length, 6);
  assert.match(parsed.problems[0], /private\.workflows\[1\].*\/@orbital\/readiness/);
});

test('a workflows value that is not a list is a problem', function() {
  const parsed = settings.workflowsFromSettings({ private: { workflows: '@orbital/chronicle,@orbital/dental' } });
  assert.deepEqual(parsed.workflows, []);
  assert.equal(parsed.problems.length, 1);
});

test('the variable and the settings list merge, settings first, each name once', function() {
  assert.deepEqual(settings.workflowsFromVariable(' @a/one , @a/two,,@a/one '), ['@a/one', '@a/two', '@a/one']);
  assert.deepEqual(settings.workflowsFromVariable(undefined), []);
  assert.deepEqual(settings.mergeWorkflowLists(['@a/one', '@a/two'], ['@a/three', '@a/one']), ['@a/one', '@a/two', '@a/three']);
  assert.deepEqual(settings.mergeWorkflowLists(undefined, undefined), []);
});

// ---------------------------------------------------------- end to end

test('resolveWorkflowLists reads the named file and adds EXTRA_WORKFLOWS', function(t) {
  const file = tempSettings(t, { private: { workflows: ['@a/one', '@a/two'] } });
  const lists = settings.resolveWorkflowLists({ env: { METEOR_SETTINGS_FILE: file, EXTRA_WORKFLOWS: '@a/three,@a/one' } });
  assert.deepEqual(lists.settingsWorkflows, ['@a/one', '@a/two']);
  assert.deepEqual(lists.variableWorkflows, ['@a/three', '@a/one']);
  assert.deepEqual(lists.workflows, ['@a/one', '@a/two', '@a/three']);
  assert.equal(lists.settingsPath, file);
  assert.equal(lists.source, 'variable');
});

test('with no settings file, only EXTRA_WORKFLOWS counts', function() {
  const lists = settings.resolveWorkflowLists({ env: { EXTRA_WORKFLOWS: '@a/one' } });
  assert.deepEqual(lists.workflows, ['@a/one']);
  assert.equal(lists.settingsPath, null);
  assert.deepEqual(settings.resolveWorkflowLists({ env: {} }).workflows, []);
});

test('a named settings file that is missing or not JSON stops the build', function(t) {
  assert.throws(function() {
    settings.resolveWorkflowLists({ env: { METEOR_SETTINGS_FILE: path.join(os.tmpdir(), 'wfsettings-no-such-file.json') } });
  }, /Could not read the settings file/);

  const broken = tempSettings(t, '{ "private": ');
  assert.throws(function() {
    settings.resolveWorkflowLists({ env: { METEOR_SETTINGS_FILE: broken } });
  }, /not valid JSON/);
});

test('a malformed list in the settings file stops the build and names the entry', function(t) {
  const file = tempSettings(t, { private: { workflows: ['@a/one', '/@a/typo'] } });
  assert.throws(function() {
    settings.resolveWorkflowLists({ env: { METEOR_SETTINGS_FILE: file } });
  }, /\/@a\/typo/);
});

// ------------------------------------------------------ the process lookup

test('ancestorCommandLines sees the command line of the process that started it', function() {
  // outer process (argv carries "meteor ... --settings") starts an inner one,
  // which looks up its ancestors and finds the outer command line.
  const inner = 'const s=require(' + JSON.stringify(modulePath) + ');' +
    'process.stdout.write(JSON.stringify(s.findSettingsPath({env:{},ancestorCommandLines:s.ancestorCommandLines(),projectRoot:' + JSON.stringify(ROOT) + '})));';
  const outer = 'const {execFileSync}=require("child_process");' +
    'process.stdout.write(execFileSync(process.execPath,["-e",' + JSON.stringify(inner) + '],{encoding:"utf8"}));';
  const output = execFileSync(process.execPath, ['-e', outer, 'meteor', 'run', '--settings', 'settings/from-ancestor.json'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), { path: path.join(ROOT, 'settings/from-ancestor.json'), source: 'ancestor' });
});
