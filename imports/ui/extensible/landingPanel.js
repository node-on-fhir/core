// imports/ui/extensible/landingPanel.js
//
// The right-hand panel of the signed-out landing page
// (NoAuthorizationPage.jsx): which views it can show, which one it starts
// on, and the text of the security notice.
//
// Views:
//   quotes    rotating quotations; always available
//   security  the security notice below; when the hipaa-compliance package is loaded
//   image     the sign-in backdrop, shown as the right-hand edge of the full
//             page; when settings.public.accounts.backgroundImagePath (or
//             its Dark variant) applies
//
// A deployment picks the starting view with
// settings.public.accounts.landingPanel ('quotes' | 'security' | 'image').
// A view that is not available falls back to quotes. The button in the
// corner steps through the available views in the order above.
//
// Zero imports: bare-checkout node --test safe
// (tests/unit/imports/ui/extensible/landingPanel.test.mjs).

export const PANEL_MODES = ['quotes', 'security', 'image'];

// What the button says when pressing it would show this view.
export const PANEL_BUTTON_LABELS = {
  quotes: 'Back to the quotations',
  security: 'About security: HIPAA and post-quantum',
  image: 'Show the picture'
};

export function availablePanelModes(options) {
  const modes = ['quotes'];
  if (options && options.securityAvailable) { modes.push('security'); }
  if (options && options.imageAvailable) { modes.push('image'); }
  return modes;
}

export function initialPanelMode(setting, available) {
  const wanted = typeof setting === 'string' ? setting.trim().toLowerCase() : '';
  return (Array.isArray(available) && available.indexOf(wanted) !== -1) ? wanted : 'quotes';
}

// The view after `current`, wrapping round. With one view there is no next.
export function nextPanelMode(current, available) {
  const modes = Array.isArray(available) && available.length > 0 ? available : ['quotes'];
  const index = modes.indexOf(current);
  return modes[(index + 1) % modes.length];
}

// The security notice. Each update is something that shipped, with its date;
// add the newest at the top and keep the list short (drop the oldest).
// Sources: CHANGELOG.md and the commit history.
export const SECURITY_NOTICE = {
  title: 'HIPAA and post-quantum',
  summary: 'Health records here sit behind a signed-in account, are released one person at a time, ' +
    'and leave an audit trail. Signatures can use ML-DSA, the post-quantum standard (FIPS 204), ' +
    'beside the existing algorithms.',
  updatesTitle: 'Recent security updates',
  updates: [
    { date: '2026-12-23', text: 'Every server method states who may call it, and patient-facing methods are tied to the caller\'s own records.' },
    { date: '2026-12-23', text: 'A HIPAA mode setting for clinical use: undeclared methods are refused, test and synthetic-data tools are off, and patient records cannot be hard-deleted.' },
    { date: '2026-12-22', text: 'OAuth tokens, authorization codes and client secrets are stored as hashes, not as readable values.' },
    { date: '2026-12-22', text: 'Token and sign-in events are written to the audit trail, where one is kept.' },
    { date: '2026-12-18', text: 'SMART Health Links and SMART Health Cards can be signed with ML-DSA.' },
    { date: '2026-12-05', text: 'ML-DSA signing keys for OAuth tokens, audit events, provenance and client assertions, switchable per use without a deploy.' }
  ]
};
