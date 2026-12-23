// import '/imports/startup/server';
// import '/imports/api/users/methods';


import { exec } from 'child_process';
// import moment from 'moment-timezone';
import { get } from 'lodash';
import { DDPGracefulShutdown } from '@meteorjs/ddp-graceful-shutdown';
import { Meteor } from 'meteor/meteor';

import LoggerModule from '/imports/lib/Logger.js';
const log = LoggerModule.Logger.for('VaultServer');

import { Patients } from '../imports/lib/schemas/SimpleSchemas/Patients';
import { CodeSystems } from '../imports/lib/schemas/SimpleSchemas/CodeSystems';
import { ValueSets } from '../imports/lib/schemas/SimpleSchemas/ValueSets';


Meteor.startup(function(){
  log.info('Meteor application framework is starting.');
  // console.log('Patients', Patients)
  // console.log('CodeSystems', CodeSystems)

  log.info('');
  log.info('Clock check...');
  // console.log('Current time zone: ' + moment.tz.guess());
  log.info('');


  // DDP Graceful Shutdown
  new DDPGracefulShutdown({
    gracePeriodMillis: 1000 * process.env.METEOR_SIGTERM_GRACE_PERIOD_SECONDS,
    server: Meteor.server,
  }).installSIGTERMHandler();


  // pick up version info
  try {
    var version = {};
    // version = JSON.parse(await Assets.getTextAsync("version.json"));    
    Meteor.settings.public.version = version;
  } catch(e) { 
    Meteor.settings.public.version = {};
  }
  log.info('Meteor.settings.public.version', { version: Meteor.settings.public.version })

  // if OAuth is configured, load oauth configs into active memory
  if(Package['symptomtic:smart-on-fhir-client']){
    log.info('Resyncing OAuth configuration....');
    Meteor.call('resyncConfiguration');
  }

  // browser content policies (Content-Security-Policy) are an important
  // security measure to only allow connections to specific websites.
  //
  // NOTE: the browser-policy package (.meteor/packages) enforces Meteor's
  // default CSP as soon as it loads — script-src 'self' 'unsafe-inline'
  // 'unsafe-eval' etc. — regardless of anything in this file. So the
  // sensible defaults below (same-origin, Google fonts/maps, blob:/data:)
  // are ALWAYS applied; otherwise the default policy silently blocks
  // pre-approved integrations like Google Maps while this block believes
  // the policy is "not configured".
  //
  // Two ways to whitelist ADDITIONAL origins:
  //   1. Set Meteor.settings.private.cors.browserPolicy (see
  //      settings/settings.fhir.server.json for an example;
  //      Meteor.settings.private.browserPolicy is the deprecated legacy
  //      location and still honored), or
  //   2. Pass a CORS environment variable at launch, e.g.
  //         CORS=https://www.wikipedia.org meteor run
  //      (comma-separated for multiple, e.g. CORS=https://a.com,https://b.com)
  //
  // We don't rely on browser-policy-common already being initialized; we
  // dynamically import (install) it on demand.

  var browserPolicyConfig = get(Meteor, 'settings.private.cors.browserPolicy');
  if (!browserPolicyConfig) {
    var legacyBrowserPolicyConfig = get(Meteor, 'settings.private.browserPolicy');
    if (legacyBrowserPolicyConfig) {
      log.warn('DEPRECATED: Meteor.settings.private.browserPolicy is deprecated. Move it to Meteor.settings.private.cors.browserPolicy. Legacy value honored for now.');
      browserPolicyConfig = legacyBrowserPolicyConfig;
    }
  }
  var corsEnv = process.env.CORS;

  // Supplying a Google Maps API key (env var or settings) means the app
  // intends to load the Maps JS SDK, so allowlist its origins in the CSP
  // without requiring every settings file to repeat a browserPolicy block.
  var googleMapsApiKey = process.env.GOOGLE_MAPS_API_KEY ||
    get(Meteor, 'settings.private.google.maps.apiKey') ||
    get(Meteor, 'settings.private.google.mapsApiKey') ||
    get(Meteor, 'settings.private.googleMapsApiKey');

  if(browserPolicyConfig || corsEnv || googleMapsApiKey){
    log.info('Configuring content-security-policy (browserPolicy setting, CORS env var, and/or Google Maps API key detected).');
  } else {
    log.info('Applying default content-security-policy allowances (defaults still applied; the browser-policy package enforces its policy regardless).');
  }

  // import { BrowserPolicy } from 'meteor/browser-policy-common';
  import('meteor/browser-policy-common').then(({ BrowserPolicy }) => {

      // ---------------------------------------------------------------
      // Sensible defaults (always applied — see note above)
      // ---------------------------------------------------------------
      BrowserPolicy.content.allowSameOriginForAll();
      BrowserPolicy.content.allowDataUrlForAll();
      BrowserPolicy.content.allowImageOrigin('* data:');
      BrowserPolicy.content.allowOriginForAll('blob:');
      BrowserPolicy.content.allowImageOrigin('blob:');
      // script-src 'unsafe-eval' and 'unsafe-inline', and an open connect-src,
      // are what a stricter deployment turns off (CareCommons security
      // assessment 2026-12-23, CORE). Each is a settings switch so a
      // deployment can tighten one at a time and run its Nightwatch and
      // Inferno suites against the result:
      //
      //   Meteor.settings.private.cors.browserPolicy = {
      //     allowEval: false,            // drops 'unsafe-eval' (the client's AJV
      //                                  // schema validation compiles with new
      //                                  // Function, so test form validation)
      //     allowInlineScripts: false,   // drops 'unsafe-inline' for scripts
      //     restrictConnect: true        // connect-src limited to this server,
      //                                  // the origins listed in allowConnectOrigin
      //                                  // and the configured interfaces (a
      //                                  // browser can then no longer fetch from
      //                                  // an arbitrary FHIR server)
      //   }
      //
      // Absent, each keeps the permissive behaviour this app has always had.
      const allowEval = get(browserPolicyConfig, 'allowEval', true) !== false;
      const allowInlineScripts = get(browserPolicyConfig, 'allowInlineScripts', true) !== false;
      const restrictConnect = get(browserPolicyConfig, 'restrictConnect', false) === true;
      if (allowEval) {
        BrowserPolicy.content.allowEval();
      } else {
        BrowserPolicy.content.disallowEval();
      }
      if (allowInlineScripts) {
        BrowserPolicy.content.allowInlineScripts();
      } else {
        // async in browser-policy-content (it re-renders the boilerplate)
        Promise.resolve(BrowserPolicy.content.disallowInlineScripts()).catch(function(error) {
          log.error('Could not disallow inline scripts', { message: error && error.message });
        });
      }
      if (restrictConnect) {
        BrowserPolicy.content.disallowConnect();
        BrowserPolicy.content.allowConnectSameOrigin();
      } else {
        log.debug('connect-src is not restricted (browserPolicy.restrictConnect is not set)');
      }
      BrowserPolicy.content.allowInlineStyles();
      const cspPosture = { allowEval: allowEval, allowInlineScripts: allowInlineScripts, restrictConnect: restrictConnect };
      if (Meteor.isProduction && (allowEval || allowInlineScripts || !restrictConnect)) {
        log.warn('Content-Security-Policy is permissive in this production deployment; see Meteor.settings.private.cors.browserPolicy (allowEval, allowInlineScripts, restrictConnect)', cspPosture);
      } else {
        log.info('Content-Security-Policy script and connect posture', cspPosture);
      }

      // local development / desktop origins
      [
        'http://localhost:3000', 
        'ws://localhost:3000', 
        'wss://localhost:3000',
        'http://localhost:12072', 
        'ws://localhost:12072', 
        'wss://localhost:12072'
      ].forEach(function(origin){
        BrowserPolicy.content.allowConnectOrigin(origin);
      });

      // ---------------------------------------------------------------
      // Additional origins from Meteor.settings.private.browserPolicy.
      // Each key maps to the matching BrowserPolicy.content method, so a
      // cross-origin FHIR server (e.g. http://localhost:3200) can be added
      // to allowConnectOrigin without touching code.
      // ---------------------------------------------------------------
      get(browserPolicyConfig, 'allowOriginForAll', []).forEach(function(origin){
        BrowserPolicy.content.allowOriginForAll(origin);
      });
      get(browserPolicyConfig, 'allowConnectOrigin', []).forEach(function(origin){
        BrowserPolicy.content.allowConnectOrigin(origin);
      });
      get(browserPolicyConfig, 'allowImageOrigin', []).forEach(function(origin){
        BrowserPolicy.content.allowImageOrigin(origin);
      });
      get(browserPolicyConfig, 'allowFrameOrigin', []).forEach(function(origin){
        BrowserPolicy.content.allowFrameOrigin(origin);
      });
      get(browserPolicyConfig, 'allowScriptOrigin', []).forEach(function(origin){
        BrowserPolicy.content.allowScriptOrigin(origin);
      });
      get(browserPolicyConfig, 'allowStyleOrigin', []).forEach(function(origin){
        BrowserPolicy.content.allowStyleOrigin(origin);
      });
      get(browserPolicyConfig, 'allowFontOrigin', []).forEach(function(origin){
        BrowserPolicy.content.allowFontOrigin(origin);
      });

      // ---------------------------------------------------------------
      // Interfaces registry (Meteor.settings.public.interfaces).
      // Every configured interface endpoint is a declared integration
      // target (inbound fetch, outbound relay, remote FHIR server), so
      // allow browser-side fetch/XHR to its origin.  Visible on
      // /server-configuration → Interfaces.
      // ---------------------------------------------------------------
      const configuredInterfaces = get(Meteor, 'settings.public.interfaces', {});
      Object.keys(configuredInterfaces).forEach(function(interfaceKey){
        const interfaceEndpoint = get(configuredInterfaces, [interfaceKey, 'channel', 'endpoint'], '');
        if(interfaceEndpoint && /^https?:\/\//.test(interfaceEndpoint)){
          try {
            const interfaceOrigin = new URL(interfaceEndpoint).origin;
            log.info('Allowing connect origin for configured interface', { interface: interfaceKey, origin: interfaceOrigin });
            BrowserPolicy.content.allowConnectOrigin(interfaceOrigin);
          } catch (parseError) {
            log.warn('Could not parse interface endpoint for browser policy', { interface: interfaceKey, endpoint: interfaceEndpoint });
          }
        } else if(interfaceEndpoint) {
          log.debug('Skipping non-http interface endpoint for browser policy', { interface: interfaceKey, endpoint: interfaceEndpoint });
        }
      });

      // ---------------------------------------------------------------
      // Iframe surfaces (SecondaryIframePanel / ExternalContentPage).
      // Every iframe URL declared in settings is an intended embed, so
      // allow its origin in frame-src — same posture as the interfaces
      // registry above. Covers settings.public.iframe.url/defaultUrl and
      // settings.public.defaults.sidebar.customIframeLinks[].url.
      // ---------------------------------------------------------------
      const declaredIframeUrls = [
        get(Meteor, 'settings.public.iframe.url', ''),
        get(Meteor, 'settings.public.iframe.defaultUrl', ''),
        get(Meteor, 'settings.public.defaults.vehiclePanels.keepTrackUrl', ''),
        get(Meteor, 'settings.public.lunaNet.dsnUrl', ''),
        get(Meteor, 'settings.public.biosim.iframeUrl', '')
      ].concat(get(Meteor, 'settings.public.defaults.sidebar.customIframeLinks', []).map(function(iframeLink){
        return get(iframeLink, 'url', '');
      }));
      const allowedFrameOrigins = {};
      declaredIframeUrls.forEach(function(iframeUrl){
        if(iframeUrl && /^https?:\/\//.test(iframeUrl)){
          try {
            const frameOrigin = new URL(iframeUrl).origin;
            if(!allowedFrameOrigins[frameOrigin]){
              allowedFrameOrigins[frameOrigin] = true;
              log.info('Allowing frame origin for configured iframe link', { origin: frameOrigin });
              BrowserPolicy.content.allowFrameOrigin(frameOrigin);
            }
          } catch (parseError) {
            log.warn('Could not parse iframe link url for browser policy', { url: iframeUrl });
          }
        }
      });

      // ---------------------------------------------------------------
      // CORS Support (legacy: Meteor.settings.public.cors)
      // ---------------------------------------------------------------
      if(Array.isArray(get(Meteor, 'settings.public.cors'))){
        Meteor.settings.public.cors.forEach(function(corsDomain){
          BrowserPolicy.content.allowOriginForAll(corsDomain);
          BrowserPolicy.content.allowConnectOrigin(corsDomain);
          BrowserPolicy.content.allowImageOrigin(corsDomain);
        });
      }

      // ---------------------------------------------------------------
      // CORS environment variable.  Lets you whitelist an origin at launch
      // without editing any settings file, e.g.
      //     CORS=https://www.wikipedia.org meteor run
      // A comma-separated list adds several origins:
      //     CORS=https://a.example.com,https://b.example.com
      // Each origin is allowed for content, connect (fetch/XHR/websocket),
      // and image loading.
      // ---------------------------------------------------------------
      if(corsEnv){
        corsEnv.split(',').map(function(corsDomain){
          return corsDomain.trim();
        }).filter(Boolean).forEach(function(corsDomain){
          log.info('Allowing CORS origin from CORS env var', { corsDomain });
          BrowserPolicy.content.allowOriginForAll(corsDomain);
          BrowserPolicy.content.allowConnectOrigin(corsDomain);
          BrowserPolicy.content.allowImageOrigin(corsDomain);
        });
      }

      // ---------------------------------------------------------------
      // Google Maps.  The Maps JS SDK loads scripts from maps.googleapis.com,
      // tiles/sprites from maps.gstatic.com, and makes XHR calls back to
      // maps.googleapis.com.  Allow those origins whenever a Maps API key
      // is configured (GOOGLE_MAPS_API_KEY env var or settings.private.google.*).
      // ---------------------------------------------------------------
      if(googleMapsApiKey){
        log.info('Google Maps API key detected; allowing maps.googleapis.com and maps.gstatic.com in content-security-policy.');
        BrowserPolicy.content.allowOriginForAll('maps.googleapis.com');
        BrowserPolicy.content.allowOriginForAll('maps.gstatic.com');
        BrowserPolicy.content.allowConnectOrigin('maps.googleapis.com');
        BrowserPolicy.content.allowImageOrigin('maps.googleapis.com');
        BrowserPolicy.content.allowImageOrigin('maps.gstatic.com');
      }

      // ---------------------------------------------------------------
      // Reference: external EHR / anatomy / reference origins.
      // Prefer adding these to Meteor.settings.private.browserPolicy
      // (e.g. "allowOriginForAll": ["https://fhir.epic.com"]) rather than
      // uncommenting here.  See settings/settings.fhir.server.json.
      // ---------------------------------------------------------------
      // BrowserPolicy.content.allowOriginForAll('https://fhir.epic.com');
      // BrowserPolicy.content.allowOriginForAll('https://fhir-ehr-code.cerner.com');
      // BrowserPolicy.content.allowOriginForAll('*.wikipedia.com');
      // BrowserPolicy.content.allowOriginForAll('*.wikipedia.org');
      // BrowserPolicy.content.allowObjectOrigin('zygotebody.com');
      // BrowserPolicy.content.allowFrameOrigin('zygotebody.com');
      // BrowserPolicy.content.allowObjectDataUrl('zygotebody.com');
      // BrowserPolicy.content.allowOriginForAll('zygotebody.com');
      // BrowserPolicy.content.allowConnectOrigin('zygotebody.com');
      // BrowserPolicy.content.allowImageOrigin('zygotebody.com');
      // BrowserPolicy.content.allowOriginForAll('http://meteor.local');
    }).catch(function(error){
      log.error('Could not load meteor/browser-policy-common; is the browser-policy package in .meteor/packages?', { error: error && error.message });
    });


  // if(Package['clinical:hipaa-logger']){
  //   console.log('HIPAA Logger Infrastructure installed and ready to use.')

  //   Meteor.call('initializeEventLog')

  //   let startupEvent = {
  //     "resourceType" : "AuditEvent",
  //     "action" : "Startup", // Type of action performed during the event
  //     "recorded" : new Date(), // R!  Time when the event occurred on source
  //     "outcome" : "Success", // Whether the event succeeded or failed
  //     "outcomeDesc" : "System Started", // Description of the event outcome
  //     "agent" : [{ // R!  Actor involved in the event
  //       "altId" : "System", // Alternative User id e.g. authentication
  //       "name" : "System", // Human-meaningful name for the agent
  //       "requestor" : false
  //     }],
  //     "source" : { // R!  Audit Event Reporter
  //       "site" : Meteor.absoluteUrl(), // Logical source location within the enterprise
  //     }
  //   };

  //   HipaaLogger.logEvent(startupEvent, {validate: get(Meteor, 'settings.public.defaults.schemas.validate', false)}, function(error, result){
  //     if(error) console.error('HipaaLogger.logEvent.error.invalidKeys', error.invalidKeys)
  //     if(result) console.error(result)
  //   });      

  //   // // refactor this to HipaaLogger
  //   // if(get(Meteor, 'settings.public.modules.fhir.AuditEvents.enabled')){
  //   //   console.log('AuditLog enabled.  Logging application startup.')
  //   //   HipaaLogger.logEvent({eventType: "Startup", userId: "System", userName: "System Account"});    
  //   // }
  // }


  // Detect the operating system.
  // possible values are: 'darwin', 'freebsd', 'linux', 'sunos' or 'win32'
  var isWin = process.platform === "win32";
  var isMac = process.platform === "darwin";

  log.info('Detecting operating system', { platform: process.platform });
  
  // // Execute a child process...
  // exec('fsutil fsinfo volumeinfo c:', (err, stdout, stderr) => {
  //   if (err) {
  //     // node couldn't execute the command
  //     return;
  //   }

  //   // the *entire* stdout and stderr (buffered)
  //   console.log(`fsutil fsinfo volumeinfo c: ${stdout}`);
  // });

  // Execute a child process...
  exec('fdesetup status', (err, stdout, stderr) => {
    if (err) {
      // node couldn't execute the command
      return;
    }

    // the *entire* stdout and stderr (buffered)
    log.info('fdesetup status', { stdout: stdout && stdout.trim() });

    if(stdout.includes("FileVault is On.")){
      log.info('FileVault is On - updating public settings');
      Meteor.settings.public.fileVault = 'on';
    } else {
      Meteor.settings.public.fileVault = 'off';
    }
  });

  log.info('Initializing codesystems...');

  // let operationOutcomeCodeSystem = JSON.parse(await Assets.getTextAsync('CodeSystem-operation-outcome.json'));
  // if(!CodeSystems.findOne({id: get(operationOutcomeCodeSystem, 'id')})){
  //   CodeSystems.insert(operationOutcomeCodeSystem, {filter: false, validate: false})
  // }

  // console.log('Initializing valuesets...');
  // let valueSetCodeSystem = JSON.parse(await Assets.getTextAsync('ValueSet-operation-outcome.json'));
  // if(!ValueSets.findOne({id: get(valueSetCodeSystem, 'id')})){
  //   ValueSets.insert(valueSetCodeSystem, {filter: false, validate: false})
  // }

  log.info('Meteor.startup() completed....');
})