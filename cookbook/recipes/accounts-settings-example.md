# Accounts and registration settings example

> **Unverified draft.** Carried over from earlier documentation on 2026-12-30.
> Key names have not been re-checked against the current code. Some may no
> longer be read.

An example settings profile for the registration dialog, header and server
interfaces.

```json
{
  "public": {
    "title": "Custom Workflow",
    "defaults": {
      "prominentHeader": true,
      "showPatientNameInHeader": true,
      "displayUserNameInHeader": true,
      "displayPollingRefreshIcon": true,
      "displayNavbars": true,
      "registration": {
        "signInWith": true,
        "displayFullLegalName": true,
        "displayNickname": true,
        "displayUsername": true,
        "displayEmail": true,
        "displayPassword": true,
        "displayInventationCode": true
      },
      "sidebar": {
        "menuItems": {
          "Registration": true,
          "Login": true
        }
      }
    },
    "interfaces": {
      "fhirServer": {
        "channel": { "endpoint": "http://localhost:3000/baseR4" }
      },
      "fhirRelay": {
        "channel": { "endpoint": "http://localhost:3000/baseR4" }
      },
      "ehrServer": {
        "channel": { "endpoint": "http://localhost:3000/baseR4" }
      },
      "oauthServer": {
        "name": "OAuth Server",
        "status": "active",
        "channel": { "endpoint": "http://localhost:3000/" }
      },
      "accountsServer": {
        "name": "Accounts Server",
        "database": "meteor",
        "host": "http://localhost",
        "port": 3000
      }
    }
  },
  "private": {
    "invitationCode": "",
    "clinicianInvitationCode": ""
  }
}
```

`displayInventationCode` is spelled as it appeared in the source. Whether the
code reads that spelling is one of the things to confirm.
