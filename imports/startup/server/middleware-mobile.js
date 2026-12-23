// imports/startup/server/middleware-mobile.js

import { Meteor } from 'meteor/meteor';
import ServerMethods from '/imports/lib/ServerMethods.js';
import { WebApp } from 'meteor/webapp';
import { Accounts } from 'meteor/accounts-base';
import { Random } from 'meteor/random';
import { get } from 'lodash';
import jwt from 'jsonwebtoken';
import tokenSigner from '/server/lib/TokenSigner.js';
import crypto from 'crypto';

console.log('Loading mobile authentication middleware...');

// Mobile authentication configuration
const mobileConfig = get(Meteor, 'settings.private.accounts.mobile', {
  enabled: true,
  jwtSecret: process.env.MOBILE_JWT_SECRET || Random.secret(),
  tokenExpiration: '30d',
  refreshTokenExpiration: '90d',
  allowMultipleDevices: true,
  requireDeviceId: true,
  enablePushNotifications: false,
  enableBiometric: false,
  apiPrefix: '/api/v1'
});

// Mobile tokens collection
const MobileTokens = new Mongo.Collection('mobile_tokens');

// Mobile authentication middleware
WebApp.connectHandlers.use(mobileConfig.apiPrefix, (req, res, next) => {
  const authHeader = req.headers.authorization;
  
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    
    try {
      // Verify JWT token
      const decoded = tokenSigner.verifyJwt(token, mobileConfig.jwtSecret, { algorithms: ['HS256'] });
      
      // Check if token is in database (not revoked)
      const tokenRecord = MobileTokens.findOne({ 
        token: crypto.createHash('sha256').update(token).digest('hex'),
        userId: decoded.userId,
        revoked: { $ne: true }
      });
      
      if (!tokenRecord) {
        throw new Error('Token not found or revoked');
      }
      
      // Update last used
      MobileTokens.update(tokenRecord._id, {
        $set: { lastUsed: new Date() },
        $inc: { useCount: 1 }
      });
      
      // Set request context
      req.mobileAuth = {
        userId: decoded.userId,
        deviceId: decoded.deviceId,
        platform: decoded.platform,
        version: decoded.version,
        tokenId: tokenRecord._id
      };
      
      // Check if token needs refresh
      const expiresIn = decoded.exp - Math.floor(Date.now() / 1000);
      if (expiresIn < 7 * 24 * 60 * 60) { // Less than 7 days
        res.setHeader('X-Token-Expires-Soon', 'true');
        res.setHeader('X-Token-Expires-In', expiresIn);
      }
      
    } catch (error) {
      req.mobileAuthError = error.message;
      
      // Don't reject the request, let the method handle authorization
      // This allows public endpoints to work
    }
  }
  
  next();
});

// Mobile-specific API endpoints
WebApp.connectHandlers.use(`${mobileConfig.apiPrefix}/auth/login`, async (req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }
  
  try {
    // Parse request body
    const body = await parseBody(req);
    const { email, password, deviceId, platform, version } = body;
    
    // Validate required fields
    if (!email || !password) {
      throw new Error('Email and password required');
    }
    
    if (mobileConfig.requireDeviceId && !deviceId) {
      throw new Error('Device ID required');
    }
    
    // Authenticate user
    const user = Meteor.users.findOne({ 'emails.address': email });
    if (!user) {
      throw new Error('Invalid credentials');
    }
    
    // Check password
    const result = Accounts._checkPassword(user, password);
    if (result.error) {
      throw new Error('Invalid credentials');
    }
    
    // Generate tokens
    const { accessToken, refreshToken } = await generateMobileTokens(user, {
      deviceId,
      platform,
      version
    });
    
    // Return response
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      accessToken,
      refreshToken,
      expiresIn: jwt.decode(accessToken).exp - Math.floor(Date.now() / 1000),
      user: {
        id: user._id,
        email: user.emails[0].address,
        profile: user.profile
      }
    }));
    
  } catch (error) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: error.message }));
  }
});

// Refresh token endpoint
WebApp.connectHandlers.use(`${mobileConfig.apiPrefix}/auth/refresh`, async (req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }
  
  try {
    const body = await parseBody(req);
    const { refreshToken } = body;
    
    if (!refreshToken) {
      throw new Error('Refresh token required');
    }
    
    // Verify refresh token
    const decoded = tokenSigner.verifyJwt(refreshToken, mobileConfig.jwtSecret, { algorithms: ['HS256'] });
    
    // Check if refresh token is valid
    const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
    const tokenRecord = MobileTokens.findOne({
      refreshToken: tokenHash,
      userId: decoded.userId,
      revoked: { $ne: true },
      type: 'refresh'
    });
    
    if (!tokenRecord) {
      throw new Error('Invalid refresh token');
    }
    
    // Get user
    const user = Meteor.users.findOne(decoded.userId);
    if (!user) {
      throw new Error('User not found');
    }
    
    // Generate new access token
    const accessToken = tokenSigner.signJwt({
      userId: user._id,
      deviceId: decoded.deviceId,
      platform: decoded.platform,
      version: decoded.version
    }, mobileConfig.jwtSecret, {
      expiresIn: mobileConfig.tokenExpiration
    });
    
    // Store new access token
    MobileTokens.insert({
      token: crypto.createHash('sha256').update(accessToken).digest('hex'),
      userId: user._id,
      deviceId: decoded.deviceId,
      type: 'access',
      createdAt: new Date(),
      lastUsed: new Date(),
      useCount: 0
    });
    
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      accessToken,
      expiresIn: jwt.decode(accessToken).exp - Math.floor(Date.now() / 1000)
    }));
    
  } catch (error) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: error.message }));
  }
});

// Logout endpoint
WebApp.connectHandlers.use(`${mobileConfig.apiPrefix}/auth/logout`, async (req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }
  
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new Error('No token provided');
    }
    
    const token = authHeader.substring(7);
    const decoded = tokenSigner.verifyJwt(token, mobileConfig.jwtSecret, { algorithms: ['HS256'] });
    
    // Revoke all tokens for this device
    MobileTokens.update({
      userId: decoded.userId,
      deviceId: decoded.deviceId,
      revoked: { $ne: true }
    }, {
      $set: { revoked: true, revokedAt: new Date() }
    }, {
      multi: true
    });
    
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
    
  } catch (error) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: error.message }));
  }
});

// Helper functions
async function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(new Error('Invalid JSON'));
      }
    });
  });
}

async function generateMobileTokens(user, deviceInfo) {
  const tokenData = {
    userId: user._id,
    deviceId: deviceInfo.deviceId,
    platform: deviceInfo.platform || 'unknown',
    version: deviceInfo.version || '1.0.0'
  };
  
  // Generate access token
  const accessToken = tokenSigner.signJwt(tokenData, mobileConfig.jwtSecret, {
    expiresIn: mobileConfig.tokenExpiration
  });
  
  // Generate refresh token
  const refreshToken = tokenSigner.signJwt({
    ...tokenData,
    type: 'refresh'
  }, mobileConfig.jwtSecret, {
    expiresIn: mobileConfig.refreshTokenExpiration
  });
  
  // Store tokens
  const now = new Date();
  
  // Check device limit
  if (!mobileConfig.allowMultipleDevices) {
    // Revoke other devices' tokens
    MobileTokens.update({
      userId: user._id,
      deviceId: { $ne: deviceInfo.deviceId },
      revoked: { $ne: true }
    }, {
      $set: { revoked: true, revokedAt: now }
    }, {
      multi: true
    });
  }
  
  // Store access token
  MobileTokens.insert({
    token: crypto.createHash('sha256').update(accessToken).digest('hex'),
    userId: user._id,
    deviceId: deviceInfo.deviceId,
    platform: deviceInfo.platform,
    type: 'access',
    createdAt: now,
    lastUsed: now,
    useCount: 0
  });
  
  // Store refresh token
  MobileTokens.insert({
    refreshToken: crypto.createHash('sha256').update(refreshToken).digest('hex'),
    userId: user._id,
    deviceId: deviceInfo.deviceId,
    platform: deviceInfo.platform,
    type: 'refresh',
    createdAt: now,
    lastUsed: now,
    useCount: 0
  });
  
  return { accessToken, refreshToken };
}

// Methods for mobile authentication (rpc migration: legacy names were already
// dotted, so canonical names are unchanged and no aliases are needed. Every
// legacy method was this.userId-guarded, so requireAuth (default true)
// preserves the pre-migration posture exactly. mobile.enableBiometric is
// deliberately NOT converted — see the residual Meteor.methods block below.)

ServerMethods.define('mobile.registerDevice', {
  allow: 'authenticated',   // self-service: handler scopes every write to context.userId
  description: 'Register or update a mobile device record for the signed-in user',
  schemaObject: {
    type: 'object',
    properties: {
      deviceId: { type: 'string' },
      platform: { type: 'string' },
      model: { type: 'string' },
      osVersion: { type: 'string' },
      appVersion: { type: 'string' },
      pushToken: { type: 'string' }
    },
    required: ['deviceId', 'platform']
  }
}, async function(params, context) {
    const deviceInfo = params;

    // Store device information
    const Devices = new Mongo.Collection('user_devices');
    Devices.upsert({
      userId: context.userId,
      deviceId: deviceInfo.deviceId
    }, {
      $set: {
        ...deviceInfo,
        userId: context.userId,
        lastSeen: new Date()
      }
    });

    return true;
});

ServerMethods.define('mobile.updatePushToken', {
  allow: 'authenticated',   // self-service: handler scopes every write to context.userId
  description: 'Update the push notification token for one of the signed-in user devices',
  positionalParams: ['deviceId', 'pushToken'],
  schemaObject: {
    type: 'object',
    properties: {
      deviceId: { type: 'string' },
      pushToken: { type: 'string' }
    },
    required: ['deviceId', 'pushToken']
  }
}, async function(params, context) {
    const Devices = new Mongo.Collection('user_devices');
    Devices.update({
      userId: context.userId,
      deviceId: params.deviceId
    }, {
      $set: { pushToken: params.pushToken, pushTokenUpdatedAt: new Date() }
    });

    return true;
});

ServerMethods.define('mobile.getActiveDevices', {
  allow: 'authenticated',   // self-service: handler reads only tokens for context.userId
  description: 'List the signed-in user devices that hold active mobile access tokens'
}, async function(params, context) {
    // Get all active tokens for user
    const activeTokens = MobileTokens.find({
      userId: context.userId,
      type: 'access',
      revoked: { $ne: true }
    }, {
      fields: { deviceId: 1, platform: 1, lastUsed: 1, createdAt: 1 }
    }).fetch();

    // Group by device
    const devices = {};
    activeTokens.forEach(token => {
      if (!devices[token.deviceId]) {
        devices[token.deviceId] = {
          deviceId: token.deviceId,
          platform: token.platform,
          firstSeen: token.createdAt,
          lastActive: token.lastUsed,
          tokenCount: 0
        };
      }
      devices[token.deviceId].tokenCount++;
      if (token.lastUsed > devices[token.deviceId].lastActive) {
        devices[token.deviceId].lastActive = token.lastUsed;
      }
    });

    return Object.values(devices);
});

ServerMethods.define('mobile.revokeDevice', {
  allow: 'authenticated',   // self-service: handler scopes the revoke to context.userId
  description: 'Revoke all mobile auth tokens for one of the signed-in user devices',
  positionalParams: ['deviceId'],
  schemaObject: {
    type: 'object',
    properties: { deviceId: { type: 'string' } },
    required: ['deviceId']
  }
}, async function(params, context) {
    // Revoke all tokens for device
    const count = MobileTokens.update({
      userId: context.userId,
      deviceId: params.deviceId,
      revoked: { $ne: true }
    }, {
      $set: { revoked: true, revokedAt: new Date() }
    }, {
      multi: true
    });

    return { revoked: count };
});

// RESIDUAL (deliberately unconverted — see .claude/ralph/jsonrpc-skipped.md):
// mobile.enableBiometric enrolls biometric credential material into
// Meteor.users services.* (account/credential-shaped), which the rpc
// migration rules exclude from conversion.
Meteor.methods({
  'mobile.enableBiometric': async function(deviceId, biometricData) {
    if (!this.userId) {
      throw new Meteor.Error('not-authenticated');
    }

    check(deviceId, String);
    check(biometricData, {
      type: String, // 'fingerprint', 'face', 'iris'
      publicKey: String
    });

    // Store biometric public key
    Meteor.users.update(this.userId, {
      $set: {
        [`services.mobile.devices.${deviceId}.biometric`]: {
          type: biometricData.type,
          publicKey: biometricData.publicKey,
          enabledAt: new Date()
        }
      }
    });

    return true;
  }
});

// Cleanup old mobile tokens
Meteor.setInterval(() => {
  // Remove expired tokens older than 30 days
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 30);
  
  const removed = MobileTokens.remove({
    $or: [
      { revoked: true, revokedAt: { $lt: cutoff } },
      { lastUsed: { $lt: cutoff } }
    ]
  });
  
  if (removed > 0) {
    console.log(`Cleaned up ${removed} expired mobile tokens`);
  }
}, 24 * 60 * 60 * 1000); // Daily

console.log('Mobile authentication middleware loaded');