// npmPackages/smart-web-messaging/client/handlers/UIHandlers.js

/**
 * Security notice:
 * This module handles navigation requests from SMART Web Messaging. The url in
 * a navigation hint comes from the embedded app and is untrusted.
 *
 * Every navigation goes through safeNavigate(), which asks
 * lib/utilities/navigationTarget.js where the browser may go and navigates
 * only to the url that rule returns:
 *   - http(s) urls on this page's own origin;
 *   - http(s) urls whose host is in settings.public.smartMessaging.trustedDomains
 *     (for example ['example.com', '*.trusted.org']).
 * Anything else is refused and reported with a
 * smart:messaging:security:blocked event.
 */

import { get } from 'lodash';
import navigationTarget from '../../lib/utilities/navigationTarget.js';

const log = (Meteor.Logger ? Meteor.Logger.for('smart-web-messaging') : console);

/**
 * Navigate to the url of a navigation hint, if the navigation rule allows it.
 * @param {string} url - URL from the hint (untrusted)
 * @param {string} method - Navigation method (replace, tab, history)
 * @param {string} target - Target for window.open
 * @returns {boolean} True if navigation was performed
 */
function safeNavigate(url, method = 'replace', target = '_self') {
  const trustedDomains = get(Meteor, 'settings.public.smartMessaging.trustedDomains', []);
  const destination = navigationTarget.resolveNavigationTarget(url, window.location.origin, trustedDomains);

  if (destination === null) {
    log.warn('Navigation blocked: the url is not on this origin or a trusted domain', { method: method });
    $(document).trigger('smart:messaging:security:blocked', {
      type: 'unsafe_navigation',
      url: url,
      method: method
    });
    return false;
  }

  // Perform the navigation based on method
  try {
    switch (method) {
      case 'replace':
        window.location.href = destination;
        break;

      case 'tab': {
        const newWindow = window.open(destination, target);
        if (newWindow && target === '_blank') {
          // Prevent window.opener attacks
          newWindow.opener = null;
        }
        break;
      }

      case 'history':
        if (window.history && window.history.pushState) {
          window.history.pushState(null, '', destination);
          $(window).trigger('popstate');
        }
        break;

      default:
        log.error('Unknown navigation method', { method: method });
        return false;
    }

    log.info('Navigation performed', { method: method });
    return true;
  } catch (error) {
    log.error('Navigation failed', { method: method, message: error.message });
    return false;
  }
}

/**
 * Handlers for ui.* messages
 */
const UIHandlers = globalThis.UIHandlers = {
  /**
   * Main handler router
   * @param {Object} message - Message to handle
   * @param {MessageEvent} event - Original event
   */
  handle: function(message, event) {
    const action = MessageTypes.getAction(message.messageType);
    
    switch (action) {
      case 'done':
        this.handleDone(message, event);
        break;
      case 'launchActivity':
        this.handleLaunchActivity(message, event);
        break;
      default:
        console.warn('UIHandlers: Unknown action', action);
        MessageHandler.sendErrorResponse(
          event.source,
          event.origin,
          message.messageId,
          'Unknown UI action'
        );
    }
  },
  
  /**
   * Handle ui.done message
   * @param {Object} message - Done message
   * @param {MessageEvent} event - Original event
   */
  handleDone: function(message, event) {
    SmartWebMessaging.debug('Received ui.done', message);
    
    const payload = get(message, 'payload', {});
    
    // Trigger done event for app to handle
    $(document).trigger('smart:messaging:done', {
      payload: payload,
      message: message,
      origin: event.origin
    });
    
    // If running in iframe and has navigation hint
    const navigationHint = get(payload, 'navigationHint');
    if (navigationHint) {
      this.processNavigationHint(navigationHint);
    }
    
    // Send acknowledgment
    MessageHandler.sendResponse(
      event.source,
      event.origin,
      message.messageId,
      {
        status: 'acknowledged'
      }
    );
  },
  
  /**
   * Handle ui.launchActivity message
   * @param {Object} message - Launch activity message
   * @param {MessageEvent} event - Original event
   */
  handleLaunchActivity: function(message, event) {
    SmartWebMessaging.debug('Received ui.launchActivity', message);
    
    const activityType = get(message, 'payload.activityType');
    const parameters = get(message, 'payload.activityParameters', {});
    const context = get(message, 'payload.launchContext', {});
    
    // Validate activity type
    if (!activityType) {
      MessageHandler.sendErrorResponse(
        event.source,
        event.origin,
        message.messageId,
        'Missing activityType'
      );
      return;
    }
    
    if (!Activities.isValid(activityType)) {
      MessageHandler.sendErrorResponse(
        event.source,
        event.origin,
        message.messageId,
        `Invalid activity type: ${activityType}`
      );
      return;
    }
    
    // Launch the activity
    ActivityLauncher.handleActivityRequest(activityType, parameters, context)
      .then(result => {
        // Send success response
        MessageHandler.sendResponse(
          event.source,
          event.origin,
          message.messageId,
          {
            status: LaunchStatusCodes.SUCCESS,
            activityType: activityType,
            result: result
          }
        );
      })
      .catch(error => {
        console.error('Activity launch failed:', error);
        // Send error response
        MessageHandler.sendResponse(
          event.source,
          event.origin,
          message.messageId,
          {
            status: LaunchStatusCodes.ERROR,
            activityType: activityType,
            error: {
              message: error.message || 'Activity launch failed'
            }
          }
        );
      });
  },
  
  /**
   * Process navigation hint
   * @param {Object} hint - Navigation hint object
   */
  processNavigationHint: function(hint) {
    const type = get(hint, 'type', 'none');
    const target = get(hint, 'target', '_self');
    const url = get(hint, 'url');
    
    SmartWebMessaging.debug('Processing navigation hint', hint);
    
    // No URL means no navigation
    if (!url) {
      if (type !== 'none') {
        console.warn('Navigation hint missing URL:', hint);
      }
      return;
    }
    
    // Map navigation type to our safe navigation method
    let navigationMethod;
    switch (type) {
      case 'none':
        // No navigation requested
        return;
        
      case 'replace':
        navigationMethod = 'replace';
        break;
        
      case 'tab':
        navigationMethod = 'tab';
        break;
        
      case 'history':
        navigationMethod = 'history';
        break;
        
      default:
        console.warn('UIHandlers: Unknown navigation type', type);
        $(document).trigger('smart:messaging:security:blocked', {
          type: 'unknown_navigation_type',
          navigationHint: hint
        });
        return;
    }
    
    // Use the safe navigation function
    const success = safeNavigate(url, navigationMethod, target);
    
    if (!success) {
      // Navigation was blocked - event already triggered by safeNavigate
      console.warn('Navigation hint blocked:', hint);
    } else {
      // Trigger success event for tracking
      $(document).trigger('smart:messaging:navigation:success', {
        url: url,
        method: navigationMethod,
        navigationHint: hint
      });
    }
  }
};