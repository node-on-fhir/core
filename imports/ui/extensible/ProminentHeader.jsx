// imports/ui/extensible/ProminentHeader.jsx
//
// Patient-context banner rendered inside Header.jsx's <Collapse> when
// settings.public.defaults.prominentHeader is true and a patient is selected.
// Brand packages can replace this app-wide via
// components: { ProminentHeader: ... } on their workflow default export
// (see extensions/API.md).
//
// Props: { patient, lastUpdated } — when `patient` is absent the component
// self-tracks Session.get('selectedPatient'), so a full-Header override can
// compose <ProminentHeader /> bare.
//
// LAYOUT CONSTRAINT: the banner toolbar must stay 64px tall — App.jsx sizes
// --header-height to 128px (main toolbar + banner) when the prominent header
// is showing, so a taller override will clip.
//
// The demographic cells after the name are not fixed: they come from the
// signed-in person's patient-header display profile (chosen in
// PatientHeaderDisplayDialog, the ID-card button in the Header) and are
// rendered by ../components/PatientHeaderFields.jsx.
//
// The Clear Patient button sits at the right edge of the banner. Header.jsx
// keeps its own copy for when this component is overridden, so an override
// does not need to render one.

import React, { useState, useEffect } from 'react';

import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import Divider from '@mui/material/Divider';
import { useTheme as useMuiTheme } from '@mui/material/styles';

import LinkedPatientBadge from '../components/LinkedPatientBadge.jsx';
import { ClearPatientButton } from '../components/ClearPatientButton.jsx';

import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { useTracker } from 'meteor/react-meteor-data';

import { get } from 'lodash';

import { FhirUtilities } from '../../FhirUtilities';
import { Patients } from '../../lib/schemas/SimpleSchemas/Patients';
import { PatientHeaderFields, DemographicItem } from '../components/PatientHeaderFields.jsx';
import { usePatientHeaderDisplay } from '../hooks/usePatientHeaderDisplay.js';

// DemographicItem moved to ../components/PatientHeaderFields.jsx; re-exported
// here because overrides and other callers import it from this module.
export { DemographicItem };

// ==============================================================================
// Main Component

export function ProminentHeader({ patient, lastUpdated }){

  const muiTheme = useMuiTheme();

  // Self-track the selected patient when no prop is supplied, so the banner
  // stays composable from full-Header overrides. Also follow the live Patients
  // record by MongoDB _id when present in Minimongo so photo/demographic writes
  // (e.g. from /my-profile or portraits.restore) appear in the header at once.
  const sessionPatient = useTracker(function(){
    return Session.get('selectedPatient');
  }, [lastUpdated]);
  const basePatient = patient || sessionPatient;
  const baseMongoId = get(basePatient, '_id', null);
  const livePatient = useTracker(function(){
    if (!baseMongoId) {
      return null;
    }
    return Patients.findOne({ _id: baseMongoId }) || null;
  }, [baseMongoId]);
  const selectedPatient = livePatient || basePatient;

  // Linked-set size for the LinkedPatientBadge. Tri-state to avoid a flash of
  // the badge before the set resolves: null (loading) -> number. Fetched via
  // the read-path method whenever the focused patient changes.
  const focusedPatientId = get(selectedPatient, '_id', get(selectedPatient, 'id', null));
  const [linkedSetSize, setLinkedSetSize] = useState(null);

  useEffect(function(){
    let cancelled = false;
    if (!focusedPatientId) {
      setLinkedSetSize(null);
      return undefined;
    }
    setLinkedSetSize(null);
    Meteor.rpc('patientLinks.getLinkedSet', { patientId: focusedPatientId })
      .then(function(result){
        if (!cancelled) {
          const members = get(result, 'members', []);
          setLinkedSetSize(Array.isArray(members) ? members.length : 0);
        }
      })
      .catch(function(error){
        if (!cancelled) {
          // Non-fatal: badge simply stays hidden. Log for observability.
          if (Meteor.Logger) {
            Meteor.Logger.for('ProminentHeader').debug('getLinkedSet failed', { message: get(error, 'message') });
          }
          setLinkedSetSize(0);
        }
      });
    return function(){ cancelled = true; };
  }, [focusedPatientId]);

  // Which demographic fields to show, in what order: the signed-in person's
  // chosen display profile (or their own customized list), falling back to the
  // deployment default and then the built-in profile, which mirrors the
  // Medical Policies flags. See imports/lib/patientHeaderProfileCore.js.
  const headerDisplay = usePatientHeaderDisplay();

  // Name and photo are fixed parts of the banner; the demographic cells that
  // follow them come from the resolved display profile.
  let patientName = '';

  // Embedded patient photo (FHIR Attachment: url preferred, else base64 data)
  // — same derivation as PatientCard. Empty → no avatar, banner unchanged.
  let patientPhotoUrl = '';

  if(selectedPatient){
    patientName = FhirUtilities.pluckName(selectedPatient);

    patientPhotoUrl = get(selectedPatient, 'photo[0].url', '');
    if(!patientPhotoUrl && get(selectedPatient, 'photo[0].data')){
      patientPhotoUrl = `data:${get(selectedPatient, 'photo[0].contentType', 'image/jpeg')};base64,${get(selectedPatient, 'photo[0].data')}`;
    }
  }

  return (
    <AppBar
      position="static"
      aria-label="Patient context"
      sx={{
        boxShadow: 1,
        backgroundColor: muiTheme.palette.appbar?.main || muiTheme.palette.primary.main,
        color: muiTheme.palette.appbar?.contrastText || muiTheme.palette.primary.contrastText
      }}
    >
      <Toolbar sx={{ paddingLeft: '75px !important', minHeight: '64px', position: 'relative' }}>
        {/* Square avatar in the left gutter (under the main toolbar's
            hamburger); absolutely positioned so the demographics keep their
            75px offset and the name stays aligned under the app title. */}
        {patientPhotoUrl && (
          <Box
            component="img"
            src={patientPhotoUrl}
            alt={patientName}
            sx={{
              position: 'absolute',
              left: 14,
              top: '50%',
              transform: 'translateY(-50%)',
              width: 48,
              height: 48,
              objectFit: 'cover',
              borderRadius: '4px'
            }}
          />
        )}
        <Box display="flex" alignItems="center" gap={3}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography
              variant="h5"
              sx={{
                fontFamily: 'Helvetica Neue, Helvetica, Arial, sans-serif',
                fontWeight: 300,
                letterSpacing: '-0.5px'
              }}
            >
              {patientName}
            </Typography>
            {/* Only shows when the focused patient's set has >1 member. */}
            <LinkedPatientBadge setSize={linkedSetSize || 0} />
          </Box>
          <Divider orientation="vertical" flexItem />
          <PatientHeaderFields
            patient={selectedPatient}
            fields={headerDisplay.resolved.fields}
            policy={headerDisplay.policy}
          />
        </Box>
        {/* Right edge, on the same line as the name (the toolbar centers its
            children vertically). */}
        <Box sx={{ flex: 1, minWidth: 16 }} />
        <ClearPatientButton />
      </Toolbar>
    </AppBar>
  );
}

export default ProminentHeader;
