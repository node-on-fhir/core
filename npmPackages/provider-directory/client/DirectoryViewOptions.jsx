// npmPackages/provider-directory/client/DirectoryViewOptions.jsx
//
// The "view options" drawer on the directory console: how search results are
// laid out. Rendered inside DirectoryConsole's .grid-console root, so every
// color comes from that component's CSS variables (theme-driven). The choices
// are saved on the person's profile by DirectoryConsole; this component only
// shows them and reports a change.

import React from 'react';
import { Box } from '@mui/material';

const GROUPS = [
  {
    key: 'endpointsFirst', label: 'SECTION ORDER',
    options: [[true, 'ENDPOINTS FIRST'], [false, 'ORGANIZATIONS FIRST']]
  },
  {
    key: 'sectionsExpanded', label: 'SECTIONS START',
    options: [[true, 'EXPANDED'], [false, 'COLLAPSED']]
  },
  {
    key: 'rowLimit', label: 'ROWS PER SECTION',
    options: [[5, '5'], [10, '10'], [25, '25'], [0, 'ALL']]
  },
  {
    key: 'overflow', label: 'LONGER SECTIONS',
    options: [['showMore', 'SHOW ALL BUTTON'], ['scroll', 'SCROLL IN PLACE']]
  },
  {
    key: 'showPrecisionScan', label: 'CITY / STATE / POSTAL CODE',
    options: [[true, 'SHOWN'], [false, 'HIDDEN']]
  }
];

export function DirectoryViewOptions({ preferences, onChange, signedIn, saveError }) {
  return (
    <Box id="directoryViewOptions" sx={{
      border: '1px solid var(--hairline)', borderTop: 'none',
      background: 'var(--panel)', px: 3, py: 2.5
    }}>
      <Box sx={{
        display: 'grid', gridTemplateColumns: { xs: '1fr', md: '220px 1fr' },
        rowGap: 1.5, columnGap: 2, alignItems: 'center'
      }}>
        {GROUPS.map(function(group) {
          return (
            <React.Fragment key={group.key}>
              <Box sx={{
                fontFamily: 'var(--mono)', fontSize: '8.5px', letterSpacing: '0.3em', color: 'var(--ink-dim)'
              }}>
                {group.label}
              </Box>
              <Box role="group" aria-label={group.label} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {group.options.map(function(option) {
                  const selected = preferences[group.key] === option[0];
                  return (
                    <button
                      key={String(option[0])}
                      type="button"
                      className="gc-chip-btn"
                      aria-pressed={selected}
                      style={selected ? {
                        color: 'var(--amber)', borderColor: 'var(--amber)',
                        background: 'color-mix(in srgb, var(--amber) 8%, transparent)'
                      } : undefined}
                      onClick={function() {
                        const patch = {};
                        patch[group.key] = option[0];
                        onChange(patch);
                      }}
                    >
                      {option[1]}
                    </button>
                  );
                })}
              </Box>
            </React.Fragment>
          );
        })}
      </Box>
      <Box sx={{
        fontFamily: 'var(--mono)', fontSize: '9px', letterSpacing: '0.16em', mt: 2,
        color: saveError ? 'var(--magenta)' : 'var(--ink-dim)'
      }}>
        {saveError
          ? 'COULD NOT SAVE — ' + String(saveError).toUpperCase()
          : (signedIn ? 'SAVED TO YOUR PROFILE' : 'SIGN IN TO KEEP THESE CHOICES')}
      </Box>
    </Box>
  );
}

export default DirectoryViewOptions;
