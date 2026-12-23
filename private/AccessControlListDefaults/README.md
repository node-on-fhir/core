# AccessControlListDefaults

The eight `Consent*.json` files here are the original hand-written
access-control Consents. They are kept as the source the default
access-policy pack's depth (actions and confidentiality ceilings) was
taken from.

They are no longer read at runtime. The pack in force is generated from
`server/lib/accessPolicyTable.js` into
`server/lib/defaultAccessPolicyConsents.json`
(`node scripts/generate-default-access-policy.cjs`).
