// imports/api/patients/photoAccess.js
//
// Shared gate for writing or generating a patient's photo: the account owner
// (user.patientId → this record) or an admin/sysadmin. Roles are read from the
// user document's `roles` array, which is where account creation writes them;
// desktop builds grant `sysadmin`, so it counts as admin here.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { Patients } from '../../lib/schemas/SimpleSchemas/Patients';

export async function resolvePatientForPhotoWrite(patientId, userId) {
  if (!patientId || typeof patientId !== 'string') {
    throw new Meteor.Error('not-found', 'Patient record not found');
  }
  // _id first, FHIR id as a separate fallback — never $or (id-lookup rule)
  let patient = await Patients.findOneAsync({ _id: patientId });
  if (!patient) {
    patient = await Patients.findOneAsync({ id: patientId });
  }
  if (!patient) {
    throw new Meteor.Error('not-found', 'Patient record not found');
  }

  const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { patientId: 1, roles: 1, username: 1 } });
  const userPatientId = get(user, 'patientId');
  const isOwner = Boolean(userPatientId) && (userPatientId === patient._id || userPatientId === patient.id);
  const roles = Array.isArray(get(user, 'roles')) ? user.roles : [];
  const isAdmin = roles.includes('admin') || roles.includes('sysadmin');
  if (!isOwner && !isAdmin) {
    throw new Meteor.Error('not-authorized', 'You can only update the photo on your own linked patient record');
  }
  return { patient: patient, user: user };
}
