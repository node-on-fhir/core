// scripts/generate-default-access-policy.cjs
//
// Writes server/lib/defaultAccessPolicyConsents.json from
// server/lib/accessPolicyTable.js. Run it after changing the table:
//
//   node scripts/generate-default-access-policy.cjs
//
// The output is checked in. tests/unit/server/lib/defaultAccessPolicy.test.mjs
// fails when the file and the table disagree.

const fs = require('fs');
const path = require('path');
const table = require('../server/lib/accessPolicyTable.js');

const target = path.join(__dirname, '..', 'server', 'lib', 'defaultAccessPolicyConsents.json');
const consents = table.buildDefaultConsents();
fs.writeFileSync(target, JSON.stringify(consents, null, 2) + '\n');
process.stdout.write('Wrote ' + consents.length + ' consents to ' + path.relative(process.cwd(), target) + '\n');
