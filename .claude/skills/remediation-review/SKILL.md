---
name: remediation-review
description: Use when asked to re-run, refresh or repeat the CareCommons Remediation Review (the red/blue security remediation verification) for a given `meteor run` or `meteor deploy` command, after a hardening PR merges, or before a Galaxy deploy. Trigger with /remediation-review <run command>.
argument-hint: <the full meteor run / meteor deploy command>
---

# Remediation Review

Owner-authorized, non-destructive re-verification of the security findings
against one concrete launch: **the run command is the unit of review**. Its
settings file and its workflow package list decide which findings apply.

Input: the run command (`$ARGUMENTS`). If none was given, ask for it once.

The report lives at one artifact address and is updated in place. Find it with
`Artifact` `action: "list"` (title "CareCommons Remediation Review") and read
it first: it holds the previous pass number, finding ids and the page markup.
Findings never go in this repository (it is public): not in this skill, not in
a commit, not in a file under the repo.

## Hard limits

| Never | Instead |
|---|---|
| Run the command you were given, or any `meteor deploy` | Boot your own local `meteor run` with the same settings file and packages |
| Probe a hosted URL | `liveProbe.mjs` refuses anything but localhost |
| Echo a key from the command or a settings file | The inspector prints names and lengths; pass the command on stdin with key values replaced by `REDACTED` |
| Kill a process by name or port | Stop only the task you started (TaskStop), then confirm ports 3000/3001 are free |
| Write, delete or bulk-read patient data | Refusal checks and `limit: 1` reads; print counts and field names only |
| Mint accounts other than `dtw-review-patient` / `dtw-review-clinician` | They are reused every pass |
| Fix findings during the review | Report; fixes are a separate request |

## Steps

1. **Inspect the command** (no boot needed):
   ```bash
   node .claude/skills/remediation-review/scripts/inspectRunCommand.cjs --json <scratchpad>/inspect.json <<'EOF'
   <the command, key values replaced with REDACTED>
   EOF
   ```
   It reports the settings posture (`[critical]`, `[change]`, `[note]`, `[ok]`),
   the hosted environment variables, which listed packages will really load
   (misspelt, duplicate or uninstalled ones are skipped by the workflow parser),
   uncommitted nested repositories, and per-package undeclared-method counts.
2. **Record the state**: `git log -1`, whether HEAD matches `origin/main`, the
   merged PR being verified.
3. **Boot locally** as a background task with the command's `--settings` file
   and the packages that load. Read the boot log line
   `RPC method access inventory` (methods, declared, undeclared, the default).
   If the settings file only works hosted (remote `MONGO_URL` lives in
   `galaxy.meteor.com.env`, which a local run ignores), that is fine.
4. **Probe**: `node .claude/skills/remediation-review/scripts/liveProbe.mjs [otherPatientMongoId]`.
   Add one probe for each open finding from the previous pass and each new
   claim worth proving. Without a real patient id, cross-patient binding is
   verified by source only: say so in the report.
5. **Source audit** with parallel read-only agents, one per lane: authorizer
   core and the fail-closed default; publications and export; outbound requests
   and configuration; the diff since the previous pass. Give each the previous
   findings and the package list. Re-read their strongest claims yourself
   before including them; mark everything else "Source".
6. **Scope every finding to the command**: applies / applies only where a named
   package is loaded / not in this launch. A finding that needs a package the
   command does not load stays listed but is tagged and not counted as a
   blocker.
7. **Stop your instance**, confirm nothing of yours is listening.
8. **Publish** to the same artifact `url`, then report in chat: verdict first,
   blockers, what was and was not verified, accounts created.

## Report contract

Keep these sections, in this order. Reuse the markup of the live page.

1. Header: pass number, date, commit, one-paragraph verdict.
2. **Settings file** info alert: path, title, deploy target, size, and the
   posture values that drive findings.
3. **Workflow packages** collapsible alert (`<details>`): summary line with
   listed / loading / skipped counts; inside, one row per package with
   directory, methods, undeclared, publications, repository state.
4. "Where things stand": the five severity tiles (Critical | High | Moderate |
   Low | Re-verified closed) shown twice, each row captioned.
   - **This launch**: findings that apply to the command's settings file and
     the packages it loads. "Closed" here includes findings the settings file
     mitigates; name those under the row.
   - **All outstanding**: every open finding across core, npmPackages and
     extensions, whatever the launch. Say what the whole-tree count rests on.
5. **Settings changes needed** info alert: one line item per change: key,
   current value, recommended value, the finding it closes. Mark the ones that
   are an operator decision (for example a sandbox that wants open sign-up).
6. Previous-pass scorecard: each prior finding as HOLDS / PARTIAL / OPEN with
   evidence.
7. Findings by severity. Every finding keeps: id (`CC<pass>-<n>`), title,
   severity, Live or Source, what happens, file locations, and a **Fix** block.
8. Punch-list ordered by risk removed per unit of effort.
9. Scope and method, including an explicit "Not covered" row.

## Common mistakes

- Reviewing the tree instead of the launch: package-conditional findings must
  be scoped to what the command loads.
- Trusting the package list as typed. `@scope` typos and uninstalled packages
  are skipped silently; the inspector's "will load" column is the list.
- Treating "undeclared: 0" at boot as tree-wide. It covers the loaded packages
  only.
- Forgetting nested repositories: `extensions/*` are separate repos, so a fix
  can exist only as an uncommitted edit on this machine.
- Reporting a refusal as proof of patient binding when the probe used a
  non-existent id.
