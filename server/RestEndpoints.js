
import { Meteor } from 'meteor/meteor';
import { WebApp } from "meteor/webapp";


import { Organizations } from '../imports/lib/schemas/SimpleSchemas/Organizations';
import { Practitioners } from '../imports/lib/schemas/SimpleSchemas/Practitioners';
import { Endpoints } from '../imports/lib/schemas/SimpleSchemas/Endpoints';
import { Networks } from '../imports/lib/schemas/SimpleSchemas/Networks';
import { InsurancePlans } from '../imports/lib/schemas/SimpleSchemas/InsurancePlans';
import { Locations } from '../imports/lib/schemas/SimpleSchemas/Locations';
import { HealthcareServices } from '../imports/lib/schemas/SimpleSchemas/HealthcareServices';
import { OrganizationAffiliations } from '../imports/lib/schemas/SimpleSchemas/OrganizationAffiliations';
import { PractitionerRoles } from '../imports/lib/schemas/SimpleSchemas/PractitionerRoles';

import bodyParser from "body-parser";
import { get } from 'lodash';

import ServerMethods from '/imports/lib/ServerMethods.js';
import { resolveRpcAuth } from '/server/rpc/RpcAuth.js';
import testSigningRoute from '/server/lib/testSigningRoute.js';

const log = (Meteor.Logger ? Meteor.Logger.for('RestEndpoints') : console);

// WebApp.handlers.use(bodyParser.urlencoded({extended: true}));
// WebApp.handlers.use(bodyParser.json());

WebApp.handlers.get("/stats", async (req, res) => {

  console.log('GET ' + '/stats');

  console.log("Organizations", Organizations)

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  const [
    organizations,
    practitioners,
    endpoints,
    networks,
    insurancePlans,
    healthcareServices,
    locations,
    organizationAffiliations,
    practitionerRoles
  ] = await Promise.all([
    Organizations.find().countAsync(),
    Practitioners.find().countAsync(),
    Endpoints.find().countAsync(),
    Networks.find().countAsync(),
    InsurancePlans.find().countAsync(),
    HealthcareServices.find().countAsync(),
    Locations.find().countAsync(),
    OrganizationAffiliations.find().countAsync(),
    PractitionerRoles.find().countAsync()
  ]);

  let returnPayload = {
    code: 200,
    data: {
      collections: {
          organizations,
          practitioners,
          endpoints,
          networks,
          insurancePlans,
          healthcareServices,
          locations,
          organizationAffiliations,
          practitionerRoles
      }
    }
  }

  console.log('Publishing stats...')
 
  res.json(returnPayload);
});



// POST /generateAndSignJwt is a TEST UTILITY: it signs a JWT with the server
// key. It answers 404 unless HONEYCOMB_TEST_SIGNING_ROUTE=true is set (and
// never in production), and even then the caller must present a login token
// for an admin or sysadmin (the role check is udapCore.signJwt's own).
// Neither the request nor the signed token is logged. The application itself
// signs through the udapCore.signJwt method, not this route.
//
// The JSON parser is attached to the route because this file is loaded before
// the app-wide parser is registered (server/FhirEndpoints.js).
WebApp.handlers.post("/generateAndSignJwt", bodyParser.json({ limit: '100kb' }), async (req, res) => {
  res.setHeader('Content-type', 'application/json');

  if (!testSigningRoute.isTestSigningRouteEnabled(process.env)) {
    res.status(404).json({ code: 404 });
    return;
  }

  let userId = null;
  try {
    const auth = await resolveRpcAuth(req);
    userId = get(auth, 'userId', null);
    const signResult = await ServerMethods.invoke('udapCore.signJwt', {
      jwtHeader: get(req, 'body.jwtHeader'),
      jwtPayload: get(req, 'body.jwtPayload')
    }, { userId: userId });
    log.info('test signing route signed a JWT', { userId: userId });
    res.json({ code: 200, data: signResult });
  } catch (error) {
    const status = testSigningRoute.statusForSigningError(error, userId);
    log.warn('test signing route refused or failed', { status: status, error: get(error, 'error', 'internal') });
    res.status(status).json({ code: status });
  }
});


// WebApp.handlers.post("/newCertificate", async (req, res) => {

//   console.log('POST ' + '/newCertificate');

//   res.setHeader('Content-type', 'application/json');
//   res.setHeader("Access-Control-Allow-Origin", "*"); 

//   console.log("");
//   console.log(req.body);
//   console.log("");

//   if(!UdapCertificates.findOne({certificate: req.body.certificate})){
//     UdapCertificates.insert(req.body)
//   }

//   res.json();
// });


