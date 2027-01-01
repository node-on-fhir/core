// imports/ui/hooks/usePatientHeaderDisplay.js
//
// Everything the patient header needs to decide what to show, gathered
// reactively in one place so the header and the dialog's preview agree:
//   policy     — the deployment's demographic policy (MedicalPolicies)
//   profiles   — the display profiles on offer (built-in + settings)
//   preference — the signed-in person's saved choice (or defaults)
//   resolved   — { profileId, customized, fields } for the header to render

import { Meteor } from 'meteor/meteor';
import { useTracker } from 'meteor/react-meteor-data';
import { get } from 'lodash';

import { getDemographicPolicy } from '/imports/lib/MedicalPolicies';
import { ServerConfiguration } from '/imports/lib/schemas/SimpleSchemas/ServerConfiguration';
import patientHeaderProfileCore from '/imports/lib/patientHeaderProfileCore.js';

const { PREFERENCE_PATH, listProfiles, listRaceProfiles, normalizePreference, resolveHeaderFields } = patientHeaderProfileCore;

export function usePatientHeaderDisplay(){
  // Runtime demographic-display overrides (Medical Policies), published from
  // ServerConfiguration. Layered over the settings baseline by getDemographicPolicy.
  const policyOverride = useTracker(function(){
    Meteor.subscribe('medicalPolicies');
    const policyDoc = ServerConfiguration.findOne({ configType: 'medicalPolicies' });
    return policyDoc ? policyDoc.data : null;
  }, []);

  // Tracked as JSON so an unrelated change to the user document does not
  // re-render the header.
  const preferenceJson = useTracker(function(){
    return JSON.stringify(get(Meteor.user(), PREFERENCE_PATH, null));
  }, []);

  const policy = getDemographicPolicy(policyOverride);
  const profiles = listProfiles(get(Meteor, 'settings.public.patientHeader.profiles'), policy);
  const raceProfiles = listRaceProfiles(get(Meteor, 'settings.public.patientHeader.raceProfiles'));
  const preference = normalizePreference(JSON.parse(preferenceJson));
  const defaultProfileId = get(Meteor, 'settings.public.patientHeader.defaultProfile');
  const defaultRaceProfileId = get(Meteor, 'settings.public.patientHeader.defaultRaceProfile');
  const defaultAdditionalFields = get(Meteor, 'settings.public.patientHeader.defaultAdditionalFields');

  return {
    policy: policy,
    profiles: profiles,
    raceProfiles: raceProfiles,
    preference: preference,
    defaultProfileId: defaultProfileId,
    defaultRaceProfileId: defaultRaceProfileId,
    defaultAdditionalFields: Array.isArray(defaultAdditionalFields) ? defaultAdditionalFields : [],
    resolved: resolveHeaderFields({
      profiles: profiles,
      raceProfiles: raceProfiles,
      preference: preference,
      defaultProfileId: defaultProfileId,
      defaultRaceProfileId: defaultRaceProfileId,
      defaultAdditionalFields: defaultAdditionalFields,
      policy: policy
    })
  };
}

export default usePatientHeaderDisplay;
