// imports/api/imageGeneration/ImageGeneration.js
//
// Provider-neutral image generation registry (server only). Core names no
// vendor: a package registers a provider (e.g. @orbital/nano-banana) and any
// package may register style contributors that add prompt fragments.
// Packages reach this through Meteor.ImageGeneration inside Meteor.startup.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

const log = (Meteor.Logger ? Meteor.Logger.for('ImageGeneration') : console);

const providers = [];
const contributors = [];

export const ERROR_MESSAGES = {
  'no-key': 'Add a Google API key to generate portraits.',
  'invalid-key': 'Google rejected your API key.',
  'quota': 'Your Google account is out of quota for now.',
  'refused': 'The model declined this prompt. Try different wording.',
  'provider-error': 'Generation failed. Try again.'
};

export const ImageGeneration = {
  ERROR_MESSAGES: ERROR_MESSAGES,

  error: function(code) {
    const known = ERROR_MESSAGES[code] ? code : 'provider-error';
    return new Meteor.Error(known, ERROR_MESSAGES[known]);
  },

  registerProvider: function(provider) {
    const name = get(provider, 'name');
    if (!name || typeof get(provider, 'generate') !== 'function') {
      log.warn('Ignoring image provider without a name and generate()', { name: name });
      return false;
    }
    if (providers.some(function(existing) { return existing.name === name; })) {
      log.warn('Image provider already registered, skipping', { name: name });
      return false;
    }
    providers.push({
      name: name,
      keyProvider: get(provider, 'keyProvider', ''),
      generate: provider.generate
    });
    log.info('Image provider registered', { name: name });
    return true;
  },

  _unregisterProvider: function(name) {
    const index = providers.findIndex(function(existing) { return existing.name === name; });
    if (index >= 0) {
      providers.splice(index, 1);
      log.info('Image provider unregistered', { name: name });
    } else {
      log.debug('No image provider to unregister', { name: name });
    }
  },

  registerStyleContributor: function(contributor) {
    const name = get(contributor, 'name');
    if (!name || typeof get(contributor, 'build') !== 'function') {
      log.warn('Ignoring style contributor without a name and build()', { name: name });
      return false;
    }
    if (contributors.some(function(existing) { return existing.name === name; })) {
      log.warn('Style contributor already registered, skipping', { name: name });
      return false;
    }
    contributors.push({
      name: name,
      purpose: get(contributor, 'purpose', 'portrait'),
      build: contributor.build
    });
    log.info('Style contributor registered', { name: name, purpose: get(contributor, 'purpose', 'portrait') });
    return true;
  },

  hasProvider: function() {
    return providers.length > 0;
  },

  getProvider: function() {
    if (providers.length === 0) { return null; }
    const wanted = get(Meteor, 'settings.private.imageGeneration.provider', '');
    if (wanted) {
      const match = providers.find(function(provider) { return provider.name === wanted; });
      if (match) { return match; }
      log.warn('Configured image provider is not registered; using the first one', { wanted: wanted });
    }
    return providers[0];
  },

  collectFragments: async function(purpose, context) {
    const fragments = [];
    let role = '';
    for (const contributor of contributors) {
      if (contributor.purpose !== purpose) { continue; }
      try {
        const built = await contributor.build(context);
        const text = typeof built === 'string' ? built : get(built, 'text', '');
        if (typeof text === 'string' && text.trim()) {
          fragments.push({ name: contributor.name, text: text });
        }
        const builtRole = get(built, 'role', '');
        if (!role && typeof builtRole === 'string' && builtRole.trim()) {
          role = builtRole.trim().slice(0, 120);
        }
      } catch (error) {
        log.warn('Style contributor threw; skipping it', { name: contributor.name, message: error.message });
      }
    }
    return { fragments: fragments, role: role };
  }
};

Meteor.ImageGeneration = ImageGeneration;
