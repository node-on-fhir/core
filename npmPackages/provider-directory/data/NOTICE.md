# Bundled terminology: sources and attribution

The JSON files in this folder are copies of published terminology. They are
rebuilt by `scripts/buildDirectoryBundles.mjs`.

| File | Source |
|---|---|
| `vhdir-codesystems.json`, `vhdir-valuesets.json`, `vhdir-searchparameters.json`, `vhdir-structuredefinitions.json` | HL7 FHIR Validated Healthcare Directory (VhDir) Implementation Guide. © HL7 International, published under Creative Commons CC0 as part of the FHIR specification family. |
| `us-core-valuesets.json` | HL7 FHIR US Core Implementation Guide 7.0.0. © HL7 International. |
| `directory-picker-sets.json`: `us-core-usps-state` | HL7 FHIR US Core Implementation Guide 3.1.1 (the last release that lists the codes). The set states: "There is no copyright restriction on this value set." |
| `directory-picker-sets.json`: `country` | ISO 3166-1 country codes as listed in the FHIR specification. |
| `directory-picker-sets.json`: `resource-types` | HL7 FHIR R4 `resource-types` code system. © HL7 International, CC0. |
| `directory-picker-sets.json`: `endpoint-connection-type` | HL7 FHIR R4. Some content from IHE®, Copyright © 2015 IHE International, Inc., from the IHE Technical Frameworks and Supplements, available for free download and use at http://www.ihe.net/Technical_Frameworks/ |
| `directory-picker-sets.json`: `insurance-plan-type` | HL7 FHIR R4 `insurance-plan-type` code system. © HL7 International, CC0. |
| `directory-picker-sets.json`: `IndividualAndGroupSpecialtiesVS` | HL7 Da Vinci PDex Plan Net Implementation Guide. The codes are from the Health Care Provider Taxonomy code set. |

## Health Care Provider Taxonomy (NUCC)

This product includes the Health Care Provider Taxonomy code set. The Health
Care Provider Taxonomy code set is copyright the American Medical Association
on behalf of the National Uniform Claim Committee (NUCC). All rights reserved.
It is made available for use free of charge with attribution. See
https://www.nucc.org/ for the current code set and terms.

## Not bundled

Value sets expanded by the National Library of Medicine Value Set Authority
Center (for example OID `2.16.840.1.114222.4.11.1066`) may not be
redistributed. They are fetched at run time with the user's own UMLS key and
are never committed to this repository.
