// imports/ui/extensible/NoAuthorizationPage.jsx
//
// Default full-page fallback rendered by AuthGuard for routes declaring
// `requireAuth: true` when no user is signed in. Brand packages can replace
// this app-wide via components: { NoAuthorizationPage: ... } on their
// workflow default export (see extensions/API.md).
//
// Formerly imports/ui/components/NotAuthorized.jsx — the old path re-exports
// this component as a deprecated alias. Keep id="notAuthorizedPage" — ONC
// Nightwatch suites select on it.

import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import WorkflowNavigation from '/imports/lib/WorkflowNavigation.js';
import { LandingDoors } from './LandingDoors.jsx';
import { useLastUser } from '/imports/accounts/client/useLastUser.js';
import { useAccountBackdrop } from '/imports/ui/theme/useAccountBackdrop.js';
import {
  SECURITY_NOTICE, PANEL_BUTTON_LABELS, availablePanelModes, initialPanelMode, nextPanelMode
} from './landingPanel.js';
const { appendReturnTo } = WorkflowNavigation;
import { get } from 'lodash';
import { Meteor } from 'meteor/meteor';

import {
  Box,
  Container,
  Typography,
  Button,
  Link,
  useTheme as useMuiTheme,
  useMediaQuery,
  alpha
} from '@mui/material';

import FingerprintIcon from '@mui/icons-material/Fingerprint';
import LockIcon from '@mui/icons-material/Lock';

// Inspirational quotes for healthcare; extend via Meteor.settings.public.inspirationalQuotes
const defaultInspirationalQuotes = [
  {
    text: "Wherever the art of medicine is loved, there is also a love of humanity.",
    author: "Hippocrates"
  },
  {
    text: "The best way to find yourself is to lose yourself in the service of others.",
    author: "Mahatma Gandhi"
  },
  {
    text: "To cure sometimes, to relieve often, to comfort always.",
    author: "Edward Trudeau"
  },
  {
    text: "The good physician treats the disease; the great physician treats the patient who has the disease.",
    author: "William Osler"
  },
  {
    text: "Medicine is not only a science; it is also an art. It does not consist of compounding pills and plasters; it deals with the very processes of life.",
    author: "Paracelsus"
  },
  {
    text: "The secret of patient care is caring for the patient.",
    author: "Francis Peabody"
  },
  {
    text: "It is more important to know what sort of person has a disease than to know what sort of disease a person has.",
    author: "Hippocrates"
  },
  {
    text: "In nothing do men more nearly approach the gods than in giving health to men.",
    author: "Cicero"
  }
];

export default function NoAuthorizationPage(props) {
  const navigate = useNavigate();
  const { lastUser, forget } = useLastUser();
  const location = useLocation();
  const muiTheme = useMuiTheme();

  // Route preservation: AuthGuard passes the blocked route as `requestedPath`
  // (pathname+search); when rendered standalone (or by a legacy JSX-element
  // override that can't take props) fall back to reading the live location —
  // the guard renders in place, so they agree. Threaded onto the sign-in /
  // sign-up navigations as ?returnTo=<encoded internal path> and consumed by
  // Login/Register pages after successful auth.
  const selfPath = location.pathname === '/' ? null : location.pathname + location.search;
  const requestedPath = get(props, 'requestedPath') || selfPath;
  const signInPath = appendReturnTo('/signin', requestedPath);
  const signUpPath = appendReturnTo('/signup', requestedPath);

  // Get Honeycomb theme for dark mode support
  const useAppTheme = Meteor.useTheme;
  const appTheme = useAppTheme ? useAppTheme() : { theme: 'light' };
  const isDark = appTheme.theme === 'dark';

  // Theme-aware colors
  const cardBgColor = isDark ? '#2a2a2a' : '#ffffff';
  const cardTextColor = isDark ? 'rgba(255, 255, 255, 0.87)' : 'rgba(0, 0, 0, 0.87)';
  const bgColor = isDark ? '#1e1e1e' : '#f5f5f5';
  const borderColor = isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.12)';
  const rightPanelBgColor = isDark ? '#121212' : undefined;

  // Only show the HIPAA promo card when the hipaa-compliance workflow package is loaded
  // (registered on the Package registry by the workflow loaders — .claude/rules/fhir/package-registry.md);
  // otherwise the right panel shows rotating inspirational quotes
  const hipaaPackageInstalled = Boolean(globalThis.Package && globalThis.Package['@node-on-fhir/hipaa-compliance']);

  // Defaults plus any additional sayings from settings
  const settingsQuotes = get(Meteor, 'settings.public.inspirationalQuotes', []);
  const inspirationalQuotes = defaultInspirationalQuotes.concat(
    Array.isArray(settingsQuotes) ? settingsQuotes.filter(quote => quote && quote.text) : []
  );

  const [currentQuoteIndex, setCurrentQuoteIndex] = useState(0);

  // What the right-hand panel shows: quotations, the security notice, or the
  // sign-in backdrop (./landingPanel.js). The deployment picks the starting
  // view (settings.public.accounts.landingPanel); the corner button steps
  // through whichever views are available.
  const backdropSx = useAccountBackdrop();
  const panelModes = availablePanelModes({
    securityAvailable: hipaaPackageInstalled,
    imageAvailable: Object.keys(backdropSx).length > 0
  });
  const [panelModeChoice, setPanelModeChoice] = useState(null);   // null = not chosen by hand yet
  const startingPanelMode = initialPanelMode(get(Meteor, 'settings.public.accounts.landingPanel'), panelModes);
  // A hand-picked view that stops being available (a theme switch can remove
  // the picture) drops back to the starting view.
  const panelMode = (panelModeChoice && panelModes.indexOf(panelModeChoice) !== -1) ? panelModeChoice : startingPanelMode;
  const upcomingPanelMode = nextPanelMode(panelMode, panelModes);

  // Rotate through quotes
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentQuoteIndex((prevIndex) => (prevIndex + 1) % inspirationalQuotes.length);
    }, 15000); // Change quote every 15 seconds

    return () => clearInterval(interval);
  }, [inspirationalQuotes.length]);

  const currentQuote = inspirationalQuotes[currentQuoteIndex % inspirationalQuotes.length];

  // Define responsive breakpoints
  const upMd = useMediaQuery(muiTheme.breakpoints.up('md')); // >= 960px
  const upLg = useMediaQuery('(min-width:1920px)'); // >= 1920px

  const handleSignIn = function() {
    navigate(signInPath);
  };

  const handleSignUp = function() {
    navigate(signUpPath);
  };

  // The account tile routes to a settings-configurable sign-in path, so a
  // deployment/brand can point it at a specific entry flow (e.g. Chronicle →
  // /signin?align=right&valign=bottom&returnTo=%2Fprovider-directory via
  // settings.public.accounts.signInPath). Defaults to the generic
  // returnTo-preserving sign-in path when unset.
  const accountTilePath = get(Meteor, 'settings.public.accounts.signInPath', signInPath);
  const handleAccountTile = function() {
    navigate(accountTilePath);
  };

  // Safely get values from settings
  const appTitle = get(Meteor, 'settings.public.title', 'NodeOnFHIR');
  // Show the host:port the app is actually served from — localhost:3000 in dev,
  // the Electron dynamic port, or the deployed DNS host — instead of a static
  // configured domain. Falls back to settings.public.domain when there's no
  // window (non-browser render).
  const appDomain = (typeof window !== 'undefined' && window.location && window.location.host)
    ? window.location.host
    : get(Meteor, 'settings.public.domain', 'nodeonfhir.localhost');
  const appVersion = get(Meteor, 'settings.public.version');
  
  // Handle version which might be an object with major/minor/patch
  let versionString = '1.0.0';
  if (typeof appVersion === 'string') {
    versionString = appVersion;
  } else if (appVersion && typeof appVersion === 'object') {
    versionString = `${appVersion.major || 1}.${appVersion.minor || 0}.${appVersion.patch || 0}`;
  }

  // Copyright line is settings-driven (deployments brand themselves);
  // falls back to the current year + app title. Strip any trailing period so
  // templates appending "." don't render "Inc..".
  const copyrightString = get(Meteor, 'settings.public.copyright',
    '© ' + new Date().getFullYear() + ' ' + appTitle).replace(/\.+$/, '');

  const lockIconSize = !upMd ? 120 : 180;
  const lockIconInnerSize = !upMd ? 60 : 80;

  // Portrait layout (single column vertical stack) - small screens
  if (!upMd) {
    return (
      <Box
        id="notAuthorizedPage"
        sx={{
          display: 'flex',
          flexDirection: 'column',
          minHeight: '100vh',
          backgroundColor: 'background.default',
        }}
      >
        {/* Top section with lock icon */}
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: 'background.paper',
            borderBottom: '1px solid',
            borderColor: 'divider',
            padding: 6,
          }}
        >
          <Box
            sx={theme => ({
              width: lockIconSize,
              height: lockIconSize,
              borderRadius: '50%',
              background: theme.palette.mode === 'dark'
                ? `linear-gradient(135deg, ${theme.palette.primary.light} 0%, ${theme.palette.primary.main} 100%)`
                : `linear-gradient(135deg, ${theme.palette.primary.main} 0%, ${theme.palette.primary.dark} 100%)`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: `0 10px 30px ${alpha(theme.palette.primary.main, 0.2)}`,
              position: 'relative',
              '&::before': {
                content: '""',
                position: 'absolute',
                width: lockIconSize - 20,
                height: lockIconSize - 20,
                borderRadius: '50%',
                backgroundColor: theme.palette.background.paper,
              }
            })}
          >
            {lastUser ? (
              <Typography sx={{ fontSize: lockIconInnerSize * 0.6, fontWeight: 600, color: 'primary.main', zIndex: 1 }}>
                {lastUser.initials}
              </Typography>
            ) : (
              <FingerprintIcon
                sx={{ fontSize: lockIconInnerSize, color: 'primary.main', zIndex: 1 }}
              />
            )}
          </Box>
        </Box>

        {/* Bottom section with content */}
        <Box
          sx={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'flex-start',
            padding: 4,
            paddingTop: 8,
            backgroundColor: 'background.default',
          }}
        >
          <Container maxWidth="sm">
            <LandingDoors
              lastUser={lastUser}
              forget={forget}
              signInPath={accountTilePath}
              signUpPath={signUpPath}
              appTitle={appTitle}
            />

            <Box sx={{ textAlign: 'center', marginTop: 6 }}>
              <Typography variant="caption" color="text.secondary">
                Version {versionString} — {copyrightString}. All rights reserved.
              </Typography>
              {hipaaPackageInstalled && (
                <>
                  <br />
                  <Typography variant="caption" color="text.secondary">
                    Protected by NodeOnFHIR Security
                  </Typography>
                </>
              )}
            </Box>
          </Container>
        </Box>
      </Box>
    );
  }

  // Landscape layout (2-panel horizontal) - medium screens
  if (!upLg) {
    return (
      <Box
        id="notAuthorizedPage"
        sx={{
          display: 'flex',
          minHeight: '100vh',
          backgroundColor: 'background.default',
          position: 'relative',
        }}
      >
        {/* Left panel - Empty */}
        <Box
          sx={{
            flex: '0 0 20%',
            backgroundColor: 'action.hover',
          }}
        />

        {/* White ribbon strips on border */}
        <Box
          sx={{
            position: 'absolute',
            left: 'calc(20% - 40px)',
            top: 0,
            width: 40,
            height: '100%',
            backgroundColor: 'background.paper',
            borderLeft: '1.5px solid',
            borderRight: '1.5px solid',
            borderColor: 'divider',
            zIndex: 1,
          }}
        />
        <Box
          sx={{
            position: 'absolute',
            left: '20%',
            top: 0,
            width: 40,
            height: '100%',
            backgroundColor: 'background.paper',
            borderLeft: '1.5px solid',
            borderRight: '1.5px solid',
            borderColor: 'divider',
            zIndex: 1,
          }}
        />

        {/* Lock icon positioned at the seam between left and middle panels */}
        <Box
          sx={{
            position: 'absolute',
            left: 'calc(20% + 4px)',
            top: '200px',
            transform: 'translate(-50%, -50%)',
            zIndex: 3,
          }}
        >
          <Box
            sx={theme => ({
              width: 200,
              height: 200,
              marginTop: '-80px',
              borderRadius: '50%',
              background: theme.palette.mode === 'dark'
                ? `linear-gradient(135deg, ${theme.palette.primary.light} 0%, ${theme.palette.primary.main} 100%)`
                : `linear-gradient(135deg, ${theme.palette.primary.main} 0%, ${theme.palette.primary.dark} 100%)`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: `0 10px 40px ${alpha(theme.palette.primary.main, 0.15)}`,
              '&::before': {
                content: '""',
                position: 'absolute',
                width: 170,
                height: 170,
                borderRadius: '50%',
                backgroundColor: theme.palette.background.paper,
              }
            })}
          >
            {lastUser ? (
            <Typography sx={{ fontSize: 54, fontWeight: 600, color: 'primary.main', zIndex: 1 }}>
              {lastUser.initials}
            </Typography>
          ) : (
            <FingerprintIcon
              sx={{ fontSize: 90, color: 'primary.main', zIndex: 1 }}
            />
          )}
          </Box>
        </Box>

        {/* Middle panel - Account selection (expanded to fill remaining space) */}
        <Box
          sx={{
            flex: '1',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: 'action.hover',
            padding: 4,
            borderLeft: '8px solid',
            borderColor: 'divider',
          }}
        >
          <Box sx={{ maxWidth: 480, width: '100%' }}>
            <LandingDoors
              lastUser={lastUser}
              forget={forget}
              signInPath={accountTilePath}
              signUpPath={signUpPath}
              appTitle={appTitle}
            />

            <Box sx={{ textAlign: 'center', marginTop: 8 }}>
              <Typography variant="caption" sx={{
                color: isDark ? 'rgba(255, 255, 255, 0.6)' : 'rgba(0, 0, 0, 0.6)'
              }}>
                Version {versionString} — {copyrightString}.
              </Typography>
              <br />
              <Typography variant="caption" sx={{
                color: isDark ? 'rgba(255, 255, 255, 0.6)' : 'rgba(0, 0, 0, 0.6)'
              }}>
                All rights reserved.
              </Typography>
              {hipaaPackageInstalled && (
                <>
                  <br />
                  <Typography variant="caption" sx={{
                    mt: 1,
                    color: isDark ? 'rgba(255, 255, 255, 0.6)' : 'rgba(0, 0, 0, 0.6)'
                  }}>
                    Protected by NodeOnFHIR Security
                  </Typography>
                </>
              )}
            </Box>
          </Box>
        </Box>
      </Box>
    );
  }

  // Widescreen layout (3-panel) - large screens
  return (
    <Box
      id="notAuthorizedPage"
      sx={{
        display: 'flex',
        // The height of the visible area between the header and footer (App.jsx
        // keeps --total-nav-height current; 0 when the navbars are hidden), not
        // 100vh: the page then fits without scrolling, and the right-hand
        // panel's picture lines up exactly with the sign-in page's backdrop.
        minHeight: 'calc(100vh - var(--total-nav-height, 0px))',
        backgroundColor: bgColor,
        position: 'relative',
      }}
    >
      {/* Left panel - Empty */}
      <Box
        sx={{
          flex: '0 0 20%',
          backgroundColor: bgColor,
        }}
      />

      {/* White ribbon strips on border */}
      <Box
        sx={{
          position: 'absolute',
          left: 'calc(20% - 40px)',
          top: 0,
          width: 40,
          height: '100%',
          backgroundColor: cardBgColor,
          borderLeft: '1.5px solid',
          borderRight: '1.5px solid',
          borderColor: borderColor,
          zIndex: 1,
        }}
      />
      <Box
        sx={{
          position: 'absolute',
          left: '20%',
          top: 0,
          width: 40,
          height: '100%',
          backgroundColor: cardBgColor,
          borderLeft: '1.5px solid',
          borderRight: '1.5px solid',
          borderColor: borderColor,
          zIndex: 1,
        }}
      />

      {/* Lock icon positioned at the seam between left and middle panels */}
      <Box
        sx={{
          position: 'absolute',
          left: 'calc(20% + 4px)',
          top: '50%',
          transform: 'translate(-50%, -50%)',
          zIndex: 3,
        }}
      >
        <Box
          sx={theme => ({
            width: 200,
            height: 200,
            marginTop: '-80px',
            borderRadius: '50%',
            background: isDark
              ? `linear-gradient(135deg, ${theme.palette.primary.light} 0%, ${theme.palette.primary.main} 100%)`
              : `linear-gradient(135deg, ${theme.palette.primary.main} 0%, ${theme.palette.primary.dark} 100%)`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: `0 10px 40px ${alpha(theme.palette.primary.main, 0.15)}`,
            '&::before': {
              content: '""',
              position: 'absolute',
              width: 170,
              height: 170,
              borderRadius: '50%',
              backgroundColor: cardBgColor,
            }
          })}
        >
          {lastUser ? (
            <Typography sx={{ fontSize: 54, fontWeight: 600, color: 'primary.main', zIndex: 1 }}>
              {lastUser.initials}
            </Typography>
          ) : (
            <FingerprintIcon
              sx={{ fontSize: 90, color: 'primary.main', zIndex: 1 }}
            />
          )}
        </Box>
      </Box>

      {/* Middle panel - Account selection */}
      <Box
        sx={{
          flex: '0 0 45%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: bgColor,
          padding: 4,
          borderLeft: '8px solid',
          borderRight: '1px solid',
          borderColor: borderColor,
        }}
      >
        <Box sx={{ maxWidth: 480, width: '100%' }}>
          <LandingDoors
              lastUser={lastUser}
              forget={forget}
              signInPath={accountTilePath}
              signUpPath={signUpPath}
              appTitle={appTitle}
            />

          <Box sx={{ textAlign: 'center', marginTop: 8 }}>
            <Typography variant="caption" sx={{
              color: isDark ? 'rgba(255, 255, 255, 0.6)' : 'rgba(0, 0, 0, 0.6)'
            }}>
              Version {versionString} — {copyrightString}.
            </Typography>
            <br />
            <Typography variant="caption" sx={{
              color: isDark ? 'rgba(255, 255, 255, 0.6)' : 'rgba(0, 0, 0, 0.6)'
            }}>
              All rights reserved.
            </Typography>
          </Box>
        </Box>
      </Box>

      {/* Right panel - quotations, the security notice, or the sign-in backdrop (./landingPanel.js) */}
      <Box
        id="landingPanel"
        data-mode={panelMode}
        sx={{
          flex: '0 0 35%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 6,
          position: 'relative',
          overflow: 'hidden',
          backgroundColor: rightPanelBgColor,
          backgroundImage: theme => `linear-gradient(135deg, ${alpha(theme.palette.primary.main, 0.08)} 0%, ${alpha(theme.palette.primary.main, 0.15)} 100%)`,
        }}
      >
        {panelMode === 'image' ? (
          // The sign-in backdrop at the size it has when it covers the whole
          // page, anchored to the right edge: this panel is 35% of the page
          // wide, so a layer 100/35 times as wide is the full page, and the
          // panel shows its right-hand part. Nothing is scaled to fit the panel.
          <Box
            id="landingPanelImage"
            aria-hidden="true"
            sx={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              right: 0,
              width: 'calc(100% / 0.35)',
              ...backdropSx
            }}
          />
        ) : null}
        <Container maxWidth="md" sx={{ position: 'relative' }}>
          {panelMode === 'image' ? null : panelMode === 'security' ? (
            <>
              <Typography
                id="landingSecurityTitle"
                variant="h4"
                component="h2"
                gutterBottom
                sx={{ fontWeight: 600, color: 'text.primary', mb: 2 }}
              >
                {SECURITY_NOTICE.title}
              </Typography>

              <Typography variant="body1" color="text.secondary" sx={{ mb: 3 }}>
                {SECURITY_NOTICE.summary}
              </Typography>

              <Box
                sx={{
                  backgroundColor: 'background.paper',
                  borderRadius: 3,
                  padding: 3,
                  boxShadow: '0 10px 40px rgba(0,0,0,0.1)',
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 2 }}>
                  <LockIcon sx={{ color: 'primary.main' }} />
                  <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                    {SECURITY_NOTICE.updatesTitle}
                  </Typography>
                </Box>
                <Box id="landingSecurityUpdates" component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                  {SECURITY_NOTICE.updates.map(function(update, index) {
                    return (
                      <Box
                        component="li"
                        key={update.date + '-' + index}
                        sx={{ display: 'flex', gap: 2, py: 0.75, alignItems: 'baseline' }}
                      >
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
                        >
                          {update.date}
                        </Typography>
                        <Typography variant="body2" color="text.primary">
                          {update.text}
                        </Typography>
                      </Box>
                    );
                  })}
                </Box>
              </Box>
            </>
          ) : (
            <Box
              sx={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <Typography
                variant="h6"
                sx={{
                  fontStyle: 'italic',
                  color: isDark ? 'rgba(255, 255, 255, 0.6)' : 'rgba(0, 0, 0, 0.6)',
                  textAlign: 'center',
                  maxWidth: 500,
                  mb: 2,
                  fontWeight: 300,
                  lineHeight: 1.6,
                  transition: 'opacity 0.5s ease-in-out',
                  opacity: 1
                }}
              >
                "{currentQuote.text}"
              </Typography>
              {currentQuote.author && (
                <Typography
                  variant="body2"
                  sx={{
                    color: isDark ? 'rgba(255, 255, 255, 0.4)' : 'rgba(0, 0, 0, 0.4)',
                    textAlign: 'center',
                    transition: 'opacity 0.5s ease-in-out',
                    opacity: 1
                  }}
                >
                  — {currentQuote.author}
                </Typography>
              )}
            </Box>
          )}
        </Container>
      </Box>

      {/* Panel view button - lower right, when there is more than one view to show */}
      {panelModes.length > 1 && (
        <Button
          id="landingPanelButton"
          variant="outlined"
          size="small"
          onClick={function() { setPanelModeChoice(upcomingPanelMode); }}
          sx={{
            position: 'fixed',
            bottom: 88, // clear the 64px footer toolbar
            right: 24,
            textTransform: 'none',
            fontSize: '0.75rem',
            color: 'text.secondary',
            borderColor: borderColor,
            // Opaque, so it stays readable over the picture.
            backgroundColor: 'background.paper',
            '&:hover': { backgroundColor: 'background.paper' },
            zIndex: 1,
          }}
        >
          {PANEL_BUTTON_LABELS[upcomingPanelMode]}
        </Button>
      )}
    </Box>
  );
}