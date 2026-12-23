// packages/patient-matching/server/methods/listPatients.js
//
// rpc-migration: Meteor.methods -> Meteor.ServerMethods.define (npmPackages
// exemplar — GLOBAL Meteor.ServerMethods). Legacy 'PatientMatching.listPatientIds'
// renamed to 'patientMatching.listPatientIds' + alias. The `if (!this.userId)
// throw` guard is deleted in favor of requireAuth (default true). phi: true —
// returns patient names/DOB/identifiers.
//
// CareCommons security assessment 2026-12-23, NF-12: any signed-in user got
// ten patients' names, birth dates and first identifier. Now limited to
// clinicians and administrators, audited, and the identifier shown is never a
// government one (SSN, licence, passport).
import { Meteor } from 'meteor/meteor';
import { isSensitiveIdentifier } from '../../lib/matchInput.js';
import { methodAccess, patientsCollection } from '../methodAccess.js';

Meteor.ServerMethods.define('patientMatching.listPatientIds', {
  description: 'List a small sample of patient ids/names/DOB for match-testing UI',
  aliases: ['PatientMatching.listPatientIds'],
  phi: true,
  allow: 'clinician'
}, async function(params, context){
  const access = methodAccess();
  await access.requireClinician(context, 'Listing patients for identity verification');
  const Patients = patientsCollection();

  try {
    // Get a few patient IDs for testing
    const patients = await Patients.find({}, {
      limit: 10,
      fields: {
        _id: 1,
        id: 1,
        'name': 1,
        'birthDate': 1,
        'identifier': 1
      }
    }).fetchAsync();

    context.log.info('Found patients for listing', { count: patients.length });
    await access.audit(context, {
      method: 'patientMatching.listPatientIds',
      action: 'read',
      resourceType: 'Patient',
      count: patients.length,
      description: 'Patient sample listed for identity verification'
    });

    // Return simplified patient info
    return patients.map(patient => ({
      id: patient.id || patient._id,
      _id: patient._id,
      name: patient.name?.[0]?.text ||
            `${patient.name?.[0]?.given?.join(' ') || ''} ${patient.name?.[0]?.family || ''}`.trim() ||
            'Unknown',
      birthDate: patient.birthDate,
      identifier: (patient.identifier || []).find(function(identifier) {
        return !isSensitiveIdentifier(identifier);
      })?.value
    }));
  } catch (error) {
    context.log.error('Error listing patients', { error: error?.message });
    throw new Meteor.Error(500, 'Failed to list patients');
  }
});
