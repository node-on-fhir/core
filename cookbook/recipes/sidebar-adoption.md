# Staged sidebar adoption

> **Unverified draft.** Carried over from earlier documentation on 2026-12-30.
> The settings names below have not been re-checked against the current
> sidebar, and the workflow steps predate NPM workflow packages. See
> `extensions/API.md` for the current extension contract.

A recommended path for bringing a new deployment from generic CRUD pages to a
locked-down, purpose-built sidebar.

1. Enable the generic menus. Estimated effort: under an hour.

   ```
   settings.public.defaults.sidebar.menuItems.FhirResources
   settings.public.defaults.sidebar.menuItems.DynamicModules
   ```

2. Load data into the system and view it in the FHIR resource CRUD pages.
   Estimated effort: a day.

3. Develop custom workflow pages and export them from your workflow package.
   Estimated effort: weeks or months.

4. Once the workflow has taken shape and you want control over the sidebar
   layout, move the entries into the
   `settings.public.defaults.sidebar.customWorkflows` array of the settings file.

5. To lock the sidebar down so users are not confused, set
   `settings.public.defaults.sidebar.menuItems.DynamicModules` to `false`.

6. To reduce confusion further, set
   `settings.public.defaults.sidebar.menuItems.FhirResources` to `false`, which
   removes the CRUD pages.

## Custom sidebar entries

Entries take the shape `{ "label", "link", "icon" }`:

```json
{
  "public": {
    "defaults": {
      "sidebar": {
        "menuItems": {
          "SidebarWorkflows": false
        },
        "customWorkflows": [
          { "label": "Patient Lookup", "link": "/patient-lookup", "icon": "ic_list" },
          { "label": "Patient Chart", "link": "/patient-chart", "icon": "document" },
          { "label": "Vital Signs", "link": "/vital-signs", "icon": "iosPulseStrong" }
        ],
        "customSettings": [
          { "label": "Server Configuration", "link": "/server-configuration", "icon": "fire" }
        ]
      }
    }
  }
}
```

## Sidebar icon names

The earlier documentation listed these icon names. Whether the current sidebar
still resolves all of them is unconfirmed.

`fire`, `user`, `userMd`, `suitcase`, `notepad`, `heartbeat`, `dashboard`,
`ic_devices`, `ic_local_pharmacy`, `ic_transfer_within_a_station`,
`eyedropper`, `location`, `erlenmeyerFlask`, `iosPulseStrong`, `hospitalO`,
`users`, `document`, `bath`, `list`, `addressCardO`, `ic_hearing`,
`ic_fingerprint`, `ic_accessible`, `thermometer3`, `stethoscope`, `umbrella`,
`envelopeO`, `ic_question_answer`, `picnic_basket`, `map`, `mapO`, `lifeRing`,
`dotCircle`, `sun`, `info`, `question`, `ic_account_balance_wallet`, `ticket`,
`ic_album`, `qrcode`, `ic_playlist_add_check`, `ic_list`, `balanceScale`,
`heartO`
