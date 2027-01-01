// npmPackages/international-patient-summary/server/index.js
//
// Server entry — loads @node-on-fhir/byollmk server methods first (so live
// model discovery and unified BYOK completions are always available whenever
// IPS is active), followed by the IPS server methods.

import '@node-on-fhir/byollmk/server';
import './methods.js';
