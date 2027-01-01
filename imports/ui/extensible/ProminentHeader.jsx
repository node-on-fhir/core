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
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import Divider from '@mui/material/Divider';
import AddAPhotoOutlinedIcon from '@mui/icons-material/AddAPhotoOutlined';
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera';
import { useTheme as useMuiTheme } from '@mui/material/styles';

import LinkedPatientBadge from '../components/LinkedPatientBadge.jsx';
import { ClearPatientButton } from '../components/ClearPatientButton.jsx';
import PhotoUploadDialog from '../profile/PhotoUploadDialog.jsx';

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

// Mirrors imports/api/patients/photoAccess.js PHOTO_WRITE_STAFF_ROLES so the
// header photo hotspot only appears for users who can save a photo.
const PHOTO_WRITE_STAFF_ROLES = [
  'admin',
  'sysadmin',
  'clinician',
  'practitioner',
  'healthcare provider',
  'healthcare practitioner'
];

// ==============================================================================
// Main Component

export function ProminentHeader({ patient, lastUpdated }){

  const muiTheme = useMuiTheme();
  const [photoDialogOpen, setPhotoDialogOpen] = useState(false);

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

  const currentUser = useTracker(function(){
    return Meteor.user();
  }, []);
  const userPatientId = get(currentUser, 'patientId', null);
  const userRoles = Array.isArray(get(currentUser, 'roles')) ? currentUser.roles : [];
  const isOwner = Boolean(userPatientId) && Boolean(selectedPatient)
    && (userPatientId === get(selectedPatient, '_id') || userPatientId === get(selectedPatient, 'id'));
  const isAuthorizedStaff = userRoles.some(function(role){
    return PHOTO_WRITE_STAFF_ROLES.includes(role);
  });
  const canEditPhoto = Boolean(selectedPatient && focusedPatientId && currentUser && (isOwner || isAuthorizedStaff));

  async function handleSavePhoto(photoAttachments, portrait){
    if (!focusedPatientId) { return; }
    await Meteor.rpc('patients.updatePhoto', {
      patientId: focusedPatientId,
      photo: photoAttachments,
      portrait: portrait || null
    });
    const sessionCurrent = Session.get('selectedPatient');
    const currentMongoId = get(selectedPatient, '_id', null);
    if (sessionCurrent && currentMongoId && sessionCurrent._id === currentMongoId) {
      const refreshed = Patients.findOne({ _id: currentMongoId });
      if (refreshed) {
        Session.set('selectedPatient', refreshed);
      } else if (Array.isArray(photoAttachments) && photoAttachments.length > 0) {
        Session.set('selectedPatient', Object.assign({}, sessionCurrent, { photo: photoAttachments }));
      }
    }
  }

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
            75px offset and the name stays aligned under the app title. When the
            signed-in user has photo-write access (owner, clinician, or admin),
            the slot acts as a hotspot to open the photo upload/generator dialog. */}
        {canEditPhoto ? (
          <Tooltip title={patientPhotoUrl ? 'Update patient photo' : 'Add patient photo'} placement="right">
            <Box
              id="prominentHeaderPhotoHotspot"
              component="button"
              type="button"
              aria-label={patientPhotoUrl ? 'Update patient photo' : 'Add patient photo'}
              onClick={function(){ setPhotoDialogOpen(true); }}
              sx={{
                position: 'absolute',
                left: 14,
                top: '50%',
                transform: 'translateY(-50%)',
                width: 48,
                height: 48,
                p: 0,
                border: patientPhotoUrl ? 'none' : '1px dashed currentColor',
                borderRadius: '4px',
                overflow: 'hidden',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'transparent',
                color: 'inherit',
                opacity: patientPhotoUrl ? 1 : 0.3,
                transition: 'opacity 0.15s ease, background-color 0.15s ease',
                '&:hover, &:focus-visible': {
                  opacity: 1,
                  backgroundColor: patientPhotoUrl ? 'transparent' : 'rgba(255, 255, 255, 0.12)',
                  outline: 'none'
                },
                '&:hover .prominentHeaderPhotoOverlay, &:focus-visible .prominentHeaderPhotoOverlay': {
                  opacity: 1
                }
              }}
            >
              {patientPhotoUrl ? (
                <React.Fragment>
                  <Box
                    component="img"
                    src={patientPhotoUrl}
                    alt={patientName}
                    sx={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      display: 'block'
                    }}
                  />
                  <Box
                    className="prominentHeaderPhotoOverlay"
                    sx={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: 'rgba(0, 0, 0, 0.45)',
                      color: '#ffffff',
                      opacity: 0,
                      transition: 'opacity 0.15s ease'
                    }}
                  >
                    <PhotoCameraIcon sx={{ fontSize: 20 }} />
                  </Box>
                </React.Fragment>
              ) : (
                <AddAPhotoOutlinedIcon sx={{ fontSize: 20 }} />
              )}
            </Box>
          </Tooltip>
        ) : patientPhotoUrl ? (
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
        ) : null}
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
      {photoDialogOpen && selectedPatient && (
        <PhotoUploadDialog
          open={photoDialogOpen}
          onClose={function(){ setPhotoDialogOpen(false); }}
          onSave={handleSavePhoto}
          patientId={focusedPatientId}
          currentPhoto={get(selectedPatient, 'photo.0')}
          title={patientName ? 'Patient photo — ' + patientName : 'Patient photo'}
        />
      )}
    </AppBar>
  );
}

export default ProminentHeader;
