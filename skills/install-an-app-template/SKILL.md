---
name: install-an-app-template
description: Install a Cynap App template (a folder of org config files shipped with this plugin) into an org, as the fulfilment of a claimed build Request. Use when `cynap-app-template list` shows a template that covers the Request.
---

# install-an-app-template — fulfil a Request with an App template

An App is a **template folder of org config files** under `templates/<appId>/` beside this file.
Installing it is ordinary operator work on a claimed build Request: the planner merges the
template into the org's shared files and you commit the result in **two ordinary commits**, the
schema alone first, then the App files. You never edit the template's records by hand.

Run the CLI from the plugin root:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-app-template.mjs" list
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-app-template.mjs" apply <appId> --org <slug> --dry-run [--dir <workdir>]
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-app-template.mjs" apply <appId> --org <slug> [--dir <workdir>]
```

Elsewhere this skill writes that as `cynap-app-template list` and `cynap-app-template apply`.

## What `apply` does

- It binds to a **fresh pull**: the directory must hold a regular `.cynap/state.json` for `--org`,
  and no file may differ from that pull. Anything else is refused.
- It plans the whole install, checks every limit over the final tree, then writes **only the first
  planned step**. It never touches `.cynap/state.json`, so the next push carries exactly that step.
- It prints the step's `effect` (`schema` or `app`), its operations (op and path, never contents),
  the parent commit, the plugin version and the seat it needs (`owner-operator`).
- `--dry-run` writes nothing.
- An installed org replans to no step: the output says `"installed": true`.

Refusals print `{ "ok": false, "code": ... }` and exit 1:

| Code | Meaning | What you do |
|---|---|---|
| `input_invalid` | Unknown `appId`, a missing or malformed org file, a portal that is not version `2.0` or names another org, a limit the final tree would break, a symlinked or foreign `.cynap/state.json`, or a `--org` that disagrees with the session's org. | Fix the cause it names. If the org itself cannot take the App, stop and report. |
| `workdir_dirty` | The directory differs from its pull, or a write failed. | Run a fresh `/cynap-pull` into an empty directory and apply again. |
| `merge_conflict` | The org already holds a record the template would add, with different content (an entity, a relationship, a Solution, a capability, a Record App, a route, a checks file). | Stop and report. Installing never modifies an existing record. |
| `ownership_conflict` | A template entity is owned by another Solution, or the capabilities file does not cover every Solution. | Stop and report. |

## Before you start

You hold an **owner-operator** seat: the App step writes the org's capabilities file, which only
that seat may commit.

**Precondition, the only one.** The org carries none of the template's files and no App overlay,
no commit is pending, and its publication is settled: in `workspace_status`,
`publication.tree_commit_sha` is non-null and equals `publication.tip`. An org already fenced is not
yours to install into: stop and report.

## The procedure

1. The Owner files a build Request.
2. Claim it with `request_operator_transition` (`verb: claim`).
3. Run `request_discover` (see the `request-discover` skill), then `cynap-app-template list`.
   Pick the template that covers the Request.
4. `/cynap-pull` into a fresh, empty directory. Run `apply <appId> --org <slug> --dry-run`, read the
   plan, then run `apply`.
5. **When the step is `schema`:** `/cynap-push`, then `/cynap-activate <sha1>`. The Owner approves by
   step-up or on the Changes page. This commit is not bound to the Request.
   After it activates, publication reports `bootstrap_ownership_unresolved` (or
   `bootstrap_zero_solution_schema_invalid` on an org with no Solution yet). That is expected: the
   new entities have no owning Solution until the App step lands, and Automation Actions stay fenced
   until then. A relationship-only schema step publishes normally. Go straight on to step 6.
6. Fresh `/cynap-pull`, then `apply` again. It now writes the `app` step. Commit it through native
   `workspace_commit` with `request_id` and a `change_overview` (see `summarize-your-change`), never
   `/cynap-push`, which cannot bind a Request. The Request must still be claimed by you; a lapsed
   claim refuses with `REQUEST_AUTHORITY_UNAVAILABLE`, so renew or re-claim, then commit again.
7. `/cynap-propose <sha2> --request <n>`: it proves the exact tree and proposes.
8. The Owner approves the Request.
9. `/cynap-activate <sha2>`. Activation checks that the Request binds this commit.
10. Close the Request with `deliver` and the activation reference.

**Record as you go.** After each step, write down the org, plugin version, parent and accepted SHA
in this session. Recovery acts only on those SHAs and stops on any other pending commit. On
`consent_denied`, stop and keep the SHA; a new approval request needs an explicit Owner
instruction. If an org has been fenced (step 5 activated, step 9 not yet) for close to 30 minutes,
escalate to the platform team before the publication-owed alarm fires.

## Re-entering an install

Read `workspace_status` once. The first matching row wins:

| State | Action |
|---|---|
| A recorded SHA is pending (`pending[].state` or `next_action.kind` is `step_up_and_activate`, `owner_approval_required` or `reconciling`) | The unbound schema SHA (commit 1): run `/cynap-activate <sha>` again. The Request-bound SHA (commit 2): read `request_get` first. `claimed` → `/cynap-propose <sha> --request <n>` (step 7); `proposed` → wait for the Owner (step 8); `approved` → `/cynap-activate <sha>`. `reconciling`: wait, never push again. `activation_incomplete` is an activate result: read the same SHA again. |
| The push outcome is unknown | Look in pending and recent commits for one with this parent and continue from it. Only if there is none, send it again: `replayed: true` means it had landed; `parent_mismatch` means pull fresh. |
| Nothing is pending | Fresh `/cynap-pull`, then `apply --dry-run`. A non-empty plan is the next step. |
| **Installed:** the replan is empty, nothing is pending, and `publication.tree_commit_sha` = `publication.tip` = the last install SHA | Close the Request (step 10). |
| The replan is empty but publication is not at the last install SHA | Stop and escalate. |

## What a template may contain

```
templates/<appId>/
  app.json                                 id (= the folder name), name, description
  README.md                                what it installs, for humans
  merge/schema.additions.json              { entities, relationships } added to context/schema.json
  merge/solutions.entry.json               the App's Solution (solution_id = appId)
  merge/business-map-capability.entry.json its capability row (solution_id = appId)
  merge/portal-record-app.json             its Record App (solutionRef = appId), no actions
  files/checks/<appId>.check.json          the App's checks suite, copied as checks/<appId>.check.json
```

Nothing else. No automations, flows, actions, rows or seed data: a template is configuration only.
