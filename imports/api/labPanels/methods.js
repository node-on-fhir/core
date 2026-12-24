// imports/api/labPanels/methods.js
//
// labPanels.survey — the intake check for the clinical panel card. It reads
// every DiagnosticReport on this server and reports which panels exist, how
// often, what results each one groups, and whether a named definition covers
// it (imports/lib/labPanelCore.js PANEL_DEFINITIONS). A panel with no
// definition still renders as a generic panel; the survey is how a new kind
// of panel "in the wild" gets noticed and given a proper definition.
//
// Read-only. Returns codes, display names and counts only: no patient, no
// values, no dates.

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { get } from 'lodash';

import { surveyPanels } from '../../lib/labPanelCore.js';

const log = (Meteor.Logger ? Meteor.Logger.for('labPanels') : console);

const DEFAULT_REPORT_LIMIT = 20000;
const ID_BATCH = 1000;

function idFromReference(reference) {
  const text = String(reference || '');
  if (text.indexOf('urn:uuid:') === 0) { return text.slice('urn:uuid:'.length); }
  return text.split('/').pop();
}

Meteor.ServerMethods.define('labPanels.survey', {
  allow: 'admin',
  description: 'Survey the DiagnosticReports on this server: which panels exist, what results they group, and which have no named panel definition yet. Codes, names and counts only.',
  requireAuth: true,
  phi: false,
  schemaObject: {
    type: 'object',
    properties: { reportLimit: { type: 'number' } }
  }
}, async function(params, context) {
  check(params, Match.Maybe({ reportLimit: Match.Optional(Number) }));
  if (!context.userId) {
    throw new Meteor.Error('not-authorized', 'Must be logged in');
  }

  const DiagnosticReports = get(Meteor, 'Collections.DiagnosticReports');
  const Observations = get(Meteor, 'Collections.Observations');
  if (!DiagnosticReports || !Observations) {
    throw new Meteor.Error('collection-unavailable', 'DiagnosticReports or Observations is not available');
  }

  const reportLimit = Math.min(Math.max(1, get(params, 'reportLimit', DEFAULT_REPORT_LIMIT)), DEFAULT_REPORT_LIMIT);
  const reports = await DiagnosticReports.find({}, {
    fields: { code: 1, result: 1 },
    limit: reportLimit
  }).fetchAsync();

  // The distinct Observations those reports point at, read code-only.
  const wanted = {};
  reports.forEach(function(report) {
    get(report, 'result', []).forEach(function(resultRef) {
      const id = idFromReference(get(resultRef, 'reference'));
      if (id) { wanted[id] = true; }
    });
  });
  const ids = Object.keys(wanted);
  const observationsById = {};
  for (let i = 0; i < ids.length; i += ID_BATCH) {
    const batch = await Observations.find(
      { id: { $in: ids.slice(i, i + ID_BATCH) } },
      { fields: { id: 1, code: 1 } }
    ).fetchAsync();
    batch.forEach(function(observation) { observationsById[observation.id] = observation; });
  }

  const panels = surveyPanels(reports, function(reference) {
    return observationsById[idFromReference(reference)];
  });

  log.info('Panel survey run', { reports: reports.length, panels: panels.length });

  return {
    reportCount: reports.length,
    truncated: reports.length >= reportLimit,
    panelCount: panels.length,
    undefinedPanelCount: panels.filter(function(panel) { return !panel.definitionId; }).length,
    panels: panels
  };
});
