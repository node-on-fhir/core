// imports/ui-modules/ClinicalPanelInstrument.jsx
//
// Inline Instrument card — a clinical panel: a named group of Observations
// (metabolic panel, lipid profile, blood count, vital signs, or any
// DiagnosticReport's results) shown one analyte per line.
//
// Three views of the same rows, switched by the toggle in the card's title
// row:
//   range   value beside a reference-range bar
//   trend   value beside a sparkline of earlier results for the same code
//   fhir    the FHIR reference (Observation/<id>) and code behind each value
//
// Every row has a copy button for its FHIR reference in all three views, and
// the footer carries the DiagnosticReport's reference when the panel came
// from one — so any value on screen can be traced to its source record.
//
// Rows come from imports/lib/labPanelCore.js buildPanelRows(). Each row is
// PANEL_ROW_HEIGHT tall in every view, so the card's height depends only on
// the row count (labPanelCore.panelHeight) and a virtualized list can size it.
//
// Presentational: no Meteor, no Session. The parent owns the view.

import React, { useState } from 'react';
import { Box, Tooltip } from '@mui/material';
import { alpha } from '@mui/material/styles';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import CheckIcon from '@mui/icons-material/Check';

import { InstrumentCard, INSTRUMENT_MONO_FONT } from './InstrumentCard';
import { RangeBar } from './RangeBar';
import { PANEL_ROW_HEIGHT } from '../lib/labPanelCore.js';

export const PANEL_VIEWS = [
  { id: 'range', label: 'Range', hint: 'Value against its reference range' },
  { id: 'trend', label: 'Trend', hint: 'Earlier results for the same test' },
  { id: 'fhir', label: 'FHIR', hint: 'The record behind each value' }
];

// ---------------------------------------------------------------------------
// Copy a FHIR reference. Falls back to a hidden textarea where the async
// clipboard API is unavailable (insecure origin, older embedded browsers).

function copyText(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return new Promise(function(resolve, reject) {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
      resolve();
    } catch (error) {
      reject(error);
    }
  });
}

export function CopyReferenceButton({ reference }) {
  const [copied, setCopied] = useState(false);

  if (!reference) {
    return <Box component="span" sx={{ width: 20 }} />;
  }

  function handleCopy(event) {
    event.stopPropagation();
    copyText(reference).then(function() {
      setCopied(true);
      setTimeout(function() { setCopied(false); }, 1500);
    }).catch(function() {
      setCopied(false);
    });
  }

  const Icon = copied ? CheckIcon : ContentCopyIcon;
  return (
    <Tooltip title={copied ? 'Copied' : 'Copy ' + reference}>
      <Box
        component="button"
        type="button"
        className="clinical-panel-copy"
        aria-label={'Copy ' + reference}
        data-reference={reference}
        onClick={handleCopy}
        sx={{
          width: 20, height: 20, p: 0, border: 0, borderRadius: '4px',
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          bgcolor: 'transparent', cursor: 'pointer',
          color: copied ? 'primary.main' : 'text.disabled',
          '&:hover': { color: 'primary.main', bgcolor: 'action.hover' },
          '&:focus-visible': { outline: '1px solid', outlineColor: 'primary.main' }
        }}
      >
        <Icon sx={{ fontSize: 12 }} />
      </Box>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------
// Sparkline of a row's earlier results. The last point is this row's value.

function Sparkline({ points, low, high }) {
  const values = (points || []).map(function(point) { return point.value; });
  if (values.length < 2) {
    return (
      <Box component="span" sx={{ fontSize: 11, color: 'text.disabled' }}>
        {values.length === 1 ? 'first result' : 'no earlier results'}
      </Box>
    );
  }

  const width = 100;
  const height = 18;
  const floor = Math.min.apply(null, values.concat(typeof low === 'number' ? [low] : []));
  const ceiling = Math.max.apply(null, values.concat(typeof high === 'number' ? [high] : []));
  const spread = (ceiling - floor) || 1;
  const x = function(index) { return (index / (values.length - 1)) * width; };
  const y = function(value) { return height - 1 - ((value - floor) / spread) * (height - 2); };
  const path = values.map(function(value, index) {
    return (index === 0 ? 'M' : 'L') + x(index).toFixed(1) + ' ' + y(value).toFixed(1);
  }).join(' ');
  const hasBand = typeof low === 'number' && typeof high === 'number';

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
      <Box
        component="svg"
        viewBox={'0 0 ' + width + ' ' + height}
        preserveAspectRatio="none"
        role="img"
        aria-label={values.length + ' results, from ' + values[0] + ' to ' + values[values.length - 1]}
        sx={{ flex: 1, minWidth: 40, height: height, overflow: 'visible' }}
      >
        {hasBand && (
          <Box
            component="rect"
            x="0" width={width}
            y={y(high)} height={Math.max(1, y(low) - y(high))}
            sx={theme => ({ fill: alpha(theme.palette.text.primary, 0.08) })}
          />
        )}
        <Box component="path" d={path} sx={{ fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, vectorEffect: 'non-scaling-stroke', color: 'text.secondary' }} />
        <Box component="circle" cx={x(values.length - 1)} cy={y(values[values.length - 1])} r="1.8" sx={{ fill: 'currentColor', color: 'primary.main' }} />
      </Box>
      <Box component="span" sx={{ fontSize: 10, color: 'text.secondary', whiteSpace: 'nowrap', fontFamily: INSTRUMENT_MONO_FONT }}>
        {'×' + values.length}
      </Box>
    </Box>
  );
}

// ---------------------------------------------------------------------------

function ViewToggle({ view, onViewChange }) {
  return (
    <Box role="group" aria-label="Panel view" className="clinical-panel-view-toggle" sx={{ marginLeft: 'auto', display: 'inline-flex', border: '1px solid', borderColor: 'divider', borderRadius: '6px', overflow: 'hidden' }}>
      {PANEL_VIEWS.map(function(option) {
        const active = option.id === view;
        return (
          <Tooltip key={option.id} title={option.hint}>
            <Box
              component="button"
              type="button"
              data-view={option.id}
              aria-pressed={active}
              onClick={function() { if (onViewChange && !active) { onViewChange(option.id); } }}
              sx={{
                border: 0, px: 1, py: '2px', fontSize: 11, lineHeight: '16px', cursor: 'pointer',
                fontFamily: 'inherit',
                bgcolor: active ? 'action.selected' : 'transparent',
                color: active ? 'text.primary' : 'text.secondary',
                '&:hover': { color: 'text.primary' },
                '&:focus-visible': { outline: '1px solid', outlineColor: 'primary.main', outlineOffset: '-1px' }
              }}
            >
              {option.label}
            </Box>
          </Tooltip>
        );
      })}
    </Box>
  );
}

// rows: labPanelCore.buildPanelRows() output.
// report: { reference, name } for the DiagnosticReport the panel came from, if any.
export function ClinicalPanelInstrument(props) {
  const { kicker, kickerRight, title, rows, report, view, onViewChange, meta, span, sx } = props || {};
  const list = rows || [];
  const activeView = PANEL_VIEWS.some(function(option) { return option.id === view; }) ? view : 'range';
  const flaggedCount = list.filter(function(row) { return row.flagged; }).length;

  const footer = (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
      {report && report.reference ? (
        <React.Fragment>
          <Box component="span" sx={{ fontFamily: INSTRUMENT_MONO_FONT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {report.reference}
          </Box>
          <CopyReferenceButton reference={report.reference} />
        </React.Fragment>
      ) : (
        <Box component="span">{meta || 'Grouped from individual results (no report record)'}</Box>
      )}
    </Box>
  );

  return (
    <InstrumentCard
      kicker={kicker}
      kickerRight={kickerRight}
      title={title}
      titleAdornment={
        <React.Fragment>
          {flaggedCount > 0 && (
            <Box component="span" className="clinical-panel-flagged" sx={{ fontSize: 11, color: 'primary.light' }}>
              {flaggedCount + ' flagged'}
            </Box>
          )}
          <ViewToggle view={activeView} onViewChange={onViewChange} />
        </React.Fragment>
      }
      meta={footer}
      span={span}
      dense
      sx={sx}
    >
      <Box
        className="clinical-panel-rows"
        data-view={activeView}
        sx={{
          display: 'grid',
          gridTemplateColumns: 'minmax(110px, 180px) minmax(84px, 120px) minmax(0, 1fr) 20px',
          gridAutoRows: PANEL_ROW_HEIGHT + 'px',
          columnGap: '14px',
          fontSize: 13,
          alignItems: 'center'
        }}
      >
        {list.map(function(row, index) {
          const hasText = row.text !== undefined && row.text !== null && row.text !== '';
          return (
            <React.Fragment key={(row.id || row.code || 'row') + ':' + index}>
              <Tooltip title={row.name && row.name !== row.analyte ? row.name : ''} placement="top-start">
                <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {row.analyte}
                </Box>
              </Tooltip>
              <Box component="span" sx={{
                fontFamily: INSTRUMENT_MONO_FONT,
                color: row.flagged ? 'primary.light' : 'text.primary',
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
              }}>
                {hasText ? row.text : '—'}
                {row.unit && <Box component="span" sx={{ fontSize: 10, color: 'text.secondary' }}> {row.unit}</Box>}
                {row.flag && <Box component="span" sx={{ fontSize: 10, ml: 0.5 }}>{row.flag}</Box>}
              </Box>
              {activeView === 'range' && (
                (typeof row.value === 'number' && (typeof row.low === 'number' || typeof row.high === 'number'))
                  ? <RangeBar value={row.value} unit={row.unit} low={row.low} high={row.high} boundLabel={row.flagged || undefined} />
                  : (
                    <Box component="span" sx={{ fontSize: 11, color: 'text.disabled', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {row.rangeText || 'no reference range'}
                    </Box>
                  )
              )}
              {activeView === 'trend' && (
                <Sparkline points={row.trend} low={row.low} high={row.high} />
              )}
              {activeView === 'fhir' && (
                <Box component="span" sx={{ fontFamily: INSTRUMENT_MONO_FONT, fontSize: 11, color: 'text.secondary', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {row.reference || 'no id'}
                  {row.code && <Box component="span" sx={{ color: 'text.disabled' }}>{'  ·  ' + row.code}</Box>}
                </Box>
              )}
              <CopyReferenceButton reference={row.reference} />
            </React.Fragment>
          );
        })}
      </Box>
    </InstrumentCard>
  );
}

export default ClinicalPanelInstrument;
