// server/rpc/testFixtureGate.js
//
// Whether this boot registers the dev/test fixture methods (rpcTest.* and the
// other *TestFixtures files). One of them mints a signed-in session for any
// role, so "not a production build" is not a strong enough condition:
// `meteor run` on a shared or staging host is a development boot whatever
// NODE_ENV says (CareCommons security assessment 2026-12-23, CC-1).
//
// The rule is server/lib/methodAccessRules.js testFixturesEnabled:
//   - never in a production build;
//   - always when TEST_RUN is set;
//   - settings.private.rpc.testFixtures true / false decides a development boot;
//   - otherwise only when ROOT_URL is a loopback address (localhost, 127.x).

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import methodAccessRules from '/server/lib/methodAccessRules.js';

const log = (Meteor.Logger ? Meteor.Logger.for('testFixtureGate') : console);

let decided = null;

export function testFixturesEnabled() {
  if (decided === null) {
    decided = methodAccessRules.testFixturesEnabled({
      isProduction: Meteor.isProduction,
      isDevelopment: Meteor.isDevelopment,
      testRun: process.env.TEST_RUN,
      setting: get(Meteor, 'settings.private.rpc.testFixtures'),
      rootUrl: process.env.ROOT_URL || Meteor.absoluteUrl()
    });
    if (decided) {
      log.warn('Dev/test fixture methods are registered (rpcTest.* can mint signed-in sessions). Never expose this boot to a network you do not control.');
    } else if (Meteor.isDevelopment) {
      log.info('Dev/test fixture methods are not registered: this development boot does not serve a loopback address. Set settings.private.rpc.testFixtures to true to register them.');
    } else {
      log.debug('Dev/test fixture methods are not registered (production build)');
    }
  }
  return decided;
}

export default testFixturesEnabled;
