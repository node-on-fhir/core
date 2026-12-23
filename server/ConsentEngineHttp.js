
import { Consents } from '../imports/lib/schemas/SimpleSchemas/Consents';
import { FhirUtilities } from '../imports/lib/FhirUtilities';

import { AccessControl } from './lib/CaslAccessControl.js';

import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { WebApp } from 'meteor/webapp';
import { get } from 'lodash';
import basicAuthSecrets from './lib/basicAuthSecrets.js';
import storedSecrets from './lib/storedSecrets.js';
import clientAccessRules from './lib/clientAccessRules.js';
import { OAuthClients } from '/imports/collections/OAuthClients';

import mongoose from 'mongoose';
import { Mongo } from '@accounts/mongo';
import { AccountsServer } from '@accounts/server';

import base64url from 'base64url'

import LoggerModule from '/imports/lib/Logger.js';
const log = LoggerModule.Logger.for('ConsentEngineHttp');

// Client roles (as server/lib/clientAccessRules.js returns them) that may use
// the consent engine over Basic auth.
const CONSENT_ENGINE_CLIENT_ROLES = ['SYSTEM', 'healthcare provider', 'healthcare practitioner'];

//---------------------------------------------------------------
// accounts and access control
let accountsServer;
Meteor.startup(async function(){
  // Need to add a default language for accessibility purposes
  WebApp.addHtmlAttributeHook(function() {
    return {
      "lang": "en"
    }
  })

  // Establish a database connection
  mongoose.connect(process.env.MONGO_URL, {
    useUnifiedTopology: true,
    useNewUrlParser: true
  });

  const db = mongoose.connection;
  let accountsMongo = new Mongo(db, {
    // options
  });

  // Connect to the accounts server for authentication 
  // Assign the module-level binding (a `let` here shadowed it, leaving
  // parseHttpAuthorization with an undefined accountsServer).
  accountsServer = new AccountsServer(
    {
      db: accountsMongo,
      tokenSecret: get(Meteor, 'settings.private.accountServerTokenSecret', Random.secret()) 
    }
  );
});

//---------------------------------------------------------------
// Methods

export async function parseHttpAuthorization(req){
  process.env.DEBUG && console.log("Parsing user authorization....")

  let isAuthorized = true;

  // Request headers carry credentials and are not logged.

  let accessToken = get(req, 'headers.session');

  if(get(Meteor, 'settings.private.accessControl.enableHttpAccessRestrictions')){
    // Refused unless a session is found: a lookup that returns nothing must not leave the request authorized.
    isAuthorized = false;
    process.env.DEBUG && console.log("parseRpcAuthorization().accessToken", accessToken)
    
    try {
      const session = await accountsServer.findSessionByAccessToken(accessToken);
      process.env.DEBUG && console.log("parseRpcAuthorization().session", session);

      if(session){
        isAuthorized = true;
      }        
    } catch (error) {
      console.log('findSessionByAccessToken.error', error)
      isAuthorized = false;
    }
  } else if(get(Meteor, 'settings.private.accessControl.enableBasicAuth') === true){
    // With Basic auth on, a request is refused unless it presents a client
    // this server accepts.
    isAuthorized = false;
    let encodedAuth = get(req, "headers.authorization");
    if(typeof encodedAuth === "string"){
      let decodedAuth = base64url.decode(encodedAuth.replace("Basic ", ""))
      // The credentials and the client record are not logged.

      let authParts = decodedAuth.split(":");
      const presentedSecret = authParts.slice(1).join(':');
      // A client is let in only when an administrator has verified it and
      // assigned it a clinical or system role: registration is open, so an id
      // and secret alone prove nothing (server/lib/clientAccessRules.js).
      if(authParts[0] && presentedSecret){
        const clientRegistration = await OAuthClients.findOneAsync({client_id: authParts[0]});
        if(clientRegistration && storedSecrets.matches(clientRegistration, 'client_secret', presentedSecret).match){
          const clientRole = clientAccessRules.basicAuthClientRole(clientRegistration);
          if(CONSENT_ENGINE_CLIENT_ROLES.includes(clientRole)){
            isAuthorized = true;
            log.debug('Basic Auth client admitted to the consent engine', { client_id: authParts[0], role: clientRole });
          } else {
            log.warn('Basic Auth refused: the client is not verified or has no clinical or system role', { client_id: authParts[0] });
          }
        } else {
          log.debug('Basic Auth credentials did not match a registered client');
        }
      } else {
        log.debug('Basic Auth header carried no client id or secret');
      }
    } else {
      log.debug('headers.authorization not set in request');
    }
  }  
  if(get(Meteor, 'settings.private.accessControl.enableTestingAccess')){
    isAuthorized = true;
  }

  return isAuthorized;
}



//---------------------------------------------------------------


if(process.env.DEBUG){


  WebApp.handlers.get("/access-control-list", async (req, res) => {

    console.log('GET ' + '/access-control-list');

    res.setHeader('Content-type', 'application/json');
    res.setHeader("Access-Control-Allow-Origin", "*");

    let isAuthorized = await parseHttpAuthorization(req);
    process.env.DEBUG_ACCOUNTS && console.log('isAuthorized', isAuthorized)

    if(isAuthorized){
      let accessControlList = [];
      Consents.find({'category.coding.code': 'IDSCL'}).forEach(function(consentRecord){
        accessControlList.push(FhirUtilities.consentIntoAccessControl(consentRecord));
      })
  
      const acl = new AccessControl(accessControlList);
  
      let returnPayload = {
        code: 200,
        data: accessControlList
      }
  
      console.log('Publishing access control list...')
     
      res.status(401).json(returnPayload);
    } else {
      res.status(401).json();
    }
   
    
  });



  WebApp.handlers.get("/access-control-test", async (req, res) => {

    console.log("GET /access-control-test");
  
    res.setHeader('Content-type', 'application/json');
    res.setHeader("Access-Control-Allow-Origin", "*");
  
    let accessControlList = [];
    Consents.find({'category.coding.code': 'IDSCL'}).forEach(function(consentRecord){
      accessControlList.push(FhirUtilities.consentIntoAccessControl(consentRecord));
    })
  
    console.log('accessControlList.length', accessControlList.length)
    console.log('accessControlList', accessControlList)
  
    const acl = new AccessControl(accessControlList);
  
    let returnPayload;
    try {
      const permission = acl.can('healthcare provider').execute('read').with({confidentiality: 'restricted'}).sync().on('Organization');    
      returnPayload = {
        code: 200,
        data: {
          granted: permission.granted,
          attributes: permission.attributes
        }
      }
    } catch (error) {
      returnPayload = {
        code: 401
      }        
    }
   
    res.json(returnPayload);
  });
}




