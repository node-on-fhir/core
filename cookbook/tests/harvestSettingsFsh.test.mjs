// cookbook/tests/harvestSettingsFsh.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseFshElements } from '../scripts/harvestSettingsFsh.mjs';

const SAMPLE = [
  'Logical: Settings',
  'Id: Settings',
  '// * ^status = #draft',
  '* public 1..1 SU BackboneElement "Public fields that are sent to the client"',
  '  * title 0..1 string "Title of the application"',
  '* public.theme 0..1 BackboneElement "Theme"',
  '* public.theme.palette.primaryColor 0..1 string "Hex color"',
  '* public.google  0..1 BackboneElement "Google Products"',
  '* public.defaults.route 0..1 string ""',
  '* public.capabilityStatement.resourceTypes 0..* string "Array of FHIR resourceTypes"',
  '* public.modules  0..1 BackboneElement "Modules (deprecated)"',
  '* public.modules.data 0..1 string ""',
  '* private.debug 0..1 boolean "Synonym for DEBUG environment variable. (deprecated)"',
  '* private.invitationCode 0..1 string "Default invitation code for new users is \'\'" // QWERTY - removed invitation code',
  '// * private.fhir.commentedOut 0..1 string "ignored"'
].join('\n');

test('parses element lines and skips comments and metadata', function() {
  const elements = parseFshElements(SAMPLE);
  assert.equal(elements.length, 11);
  assert.equal(elements.some(function(e) { return e.path.indexOf('commentedOut') !== -1; }), false);
});

test('indented lines become children of the line above', function() {
  const elements = parseFshElements(SAMPLE);
  const title = elements.find(function(e) { return e.path === 'public.title'; });
  assert.equal(title.description, 'Title of the application');
  assert.equal(title.fshType, 'string');
  const theme = elements.find(function(e) { return e.path === 'public.theme'; });
  assert.equal(theme.fshType, 'BackboneElement');
});

test('flags, double spaces, 0..* and trailing comments are handled', function() {
  const elements = parseFshElements(SAMPLE);
  const root = elements.find(function(e) { return e.path === 'public'; });
  assert.equal(root.cardinality, '1..1');
  assert.equal(root.fshType, 'BackboneElement');
  assert.ok(elements.find(function(e) { return e.path === 'public.google'; }));
  assert.equal(elements.find(function(e) { return e.path === 'public.capabilityStatement.resourceTypes'; }).cardinality, '0..*');
  const code = elements.find(function(e) { return e.path === 'private.invitationCode'; });
  assert.equal(code.description, "Default invitation code for new users is ''");
});

test('deprecated is read from the description and inherited by children', function() {
  const elements = parseFshElements(SAMPLE);
  const byPath = {};
  elements.forEach(function(e) { byPath[e.path] = e; });
  assert.equal(byPath['private.debug'].deprecated, true);
  assert.equal(byPath['public.modules'].deprecated, true);
  assert.equal(byPath['public.modules.data'].deprecated, true);
  assert.equal(byPath['public.theme'].deprecated, false);
  assert.equal(byPath['public.defaults.route'].description, '');
});

test('the committed seed has the harvested counts, unique and sorted paths', function() {
  const seed = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../reference/seeds/settingsFshSeed.json', import.meta.url)), 'utf8'));
  const elements = seed.elements;
  assert.equal(elements.length, 219);
  assert.equal(elements.filter(function(e) { return e.description && e.description.length > 0; }).length, 105);
  assert.equal(elements.filter(function(e) { return e.deprecated === true; }).length, 22);
  const paths = elements.map(function(e) { return e.path; });
  assert.equal(new Set(paths).size, paths.length);
  assert.deepEqual(paths.slice().sort(), paths);
});
