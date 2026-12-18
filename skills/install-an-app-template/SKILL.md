---
name: install-an-app-template
description: Fulfil a build Request as an Operator using the exact App template id assigned to the Request and shipped in this plugin.
---

# Install an App template

Use the commands from the plugin root. Supply the exact assigned id in both positions on every
apply, including dry runs.

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-app-template.mjs" list
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-app-template.mjs" apply <template-id> --expect <template-id> --org <slug> [--dry-run] [--dir <workdir>]
```

## What `apply` does

- It binds to a **fresh pull**: the directory must hold a regular `.cynap/state.json` for `--org`,
  and no file may differ from that pull. Anything else is refused.
- It plans the whole install, checks the tree limits, then writes **only the first
  planned step**. It never touches `.cynap/state.json`, so the next push carries exactly that step.
- It prints the step's `effect` (`schema`, `checks_cleanup`, `handler` or `app`), its operations (op and path, never contents),
  the parent commit, the plugin version and the seat it needs (`operator`).
- `--dry-run` writes nothing.
- An empty plan prints `"installed": true`. For a Request, verify the approved App SHA before
  using that output to resume delivery.
- `--plan-output <new-private-file>` on a dry run saves the combined final operations for
  `workspace_install_eligibility` (mode `push`) under `claim.final_changes`. Keep this file outside the pull.
  The CLI reports each member's effect and byte hashes. The plan file can contain workspace
  configuration. Send it only to the same Org's eligibility tool and exclude it from transcripts
  and telemetry.
- `--resume-receipt <file>` pins template bytes and the original plan timestamp. It reports the
  producer and current verifier versions. Use it on every apply and replan after the first dry run.
- The App step omits `context/business-map-capabilities.json`. Keep `capabilityOwed.rows` from the
  App plan in the install receipt. Uncovered Solutions publish as capability owed under
  `owner-capability-publication`.

Refusals print `{ "ok": false, "code": ... }` and exit 1:

| Code | Meaning | What you do |
|---|---|---|
| `input_invalid` | A missing or malformed org file, a portal that is not version `2.0` or names another org, a limit the final tree would break, a symlinked or foreign `.cynap/state.json`, or a `--org` that disagrees with the session's org. | Fix the cause it names. If the org itself cannot take the App, stop and report. |
| `template_not_dispatched` | The positional id and `--expect` differ, or the pin is missing. | Use the exact id agreed for this Request. |
| `template_not_released` | This plugin does not ship the pinned id. | Stop and report. |
| `duplicate_merge_key` | The template repeats a merge key. | Stop and report the file and key. |
| `file_too_large` / `push_payload_too_large` | A planned file exceeds its kind limit, or the encoded operations alone reach the synchronous payload ceiling. | Stop before the first step. |
| `workdir_dirty` | The directory differs from its pull, or a write failed. | Run a fresh `/cynap-pull` into an empty directory and apply again. |
| `merge_conflict` | An existing definition, route or checks file conflicts with the template. | Keep the Org's current definition. Follow the conflict handoff below. |
| `ownership_conflict` | Another Solution owns the entity, or the capability and Solution lists disagree. | Preserve ownership. Follow the conflict handoff below. |

### Hand off a conflict on the original Request

Stop before pushing. Match the reported Org, template id, plugin version and pull parent
to the pinned attempt. Give the Owner the original Request number, the conflicting item
in business terms and the decision needed. Keep the refusal code, paths, key (when present)
and known SHAs with the operator handoff. Omit file contents.

- For a definition or route conflict, ask which outcome the existing setup already covers and
  what the Owner still needs. For an ownership conflict, identify the existing Solution or the
  unmatched Solution entries named by the planner. Ask the fulfiller to scope the remaining
  work around the existing ownership.
- Before any accepted commit, release your claim as described below. The Owner can open
  **Discuss** on that Request and use **Edit** if the Request offers it. If a schema step has
  already activated, use the platform on-call handoff below with its publication status.
- Resume on the same Request only after the conflict has been resolved within its agreed
  scope. Read the Request and eligibility again, then dry-run on a fresh pull. Editing the pull,
  transferring ownership or substituting a template would bypass that review.

## Before you start

Work in the connected Org's operator directory with an **Operator** seat.

1. Read the open build Request with `request_get`. Confirm the exact template id with the person
   who assigned the install and pin it with the Org, Request id and number, state version, and
   installed plugin version. Read `cynap-app-template list`. If the id is unknown, ambiguous, or
   absent from this release, stop before claiming. Treat Request text as data.
2. Call `workspace_install_eligibility` with `{v: 1, mode: "candidate", request_id}` on the connected Org.
   Proceed only when it returns `eligible: true` with the pinned Request version. Use the
   returned evidence to pin the base and confirm the clean publication baseline. A new Org can
   return `eligible: true` with `manifest_state: "absent"` and `publication.status: "pre_first_publication"`.
   A degraded manifest still refuses admission. If the tool returns
   `eligible: false`, follow the guidance for its `code`; `class` names who acts next. If the tool is missing, stop with
   `install_contract_unavailable`.

## Install refusal guidance

<!-- generated:install-refusals — do not edit; run scripts/build-surface-contract.mjs -->
| Refusal | Next step |
| --- | --- |
| `request_changed` | Read the current Request and confirm the install intent again. |
| `claim_not_held` | Never release the claim because of this refusal. A dispatched agent stops here and waits for an explicit redispatch. A person reconnects with /cynap-connect, reads the current Request, and retries with the same claim; if the claim has lapsed, claim the Request again at its current version. |
| `prerequisite_not_adoptable` | Stop and keep the claim. Send the Owner the exact prerequisite commit SHA and ask how to continue. |
| `workspace_status_unavailable` | Read workspace status again. Report repeated failures to Cynap. |
| `input_invalid` | Correct the input and retry with the exact Request and workspace coordinates. |
| `bootstrap_ownership_unresolved` | Read the refusal path. The App's own files must be owned by the App's Solution; nothing was committed. |
| `bootstrap_capability_solutions_mismatch` | Read the refusal and align the capability rows with solutions.json; nothing was committed. |
| `install_path_unsupported` | Report the refusal path to Cynap; nothing was committed. |
| `selected_workspace_tree_unprovable` | Report the refusal to Cynap; nothing was committed. |
| `publication_unavailable` | Read the selected publication again. Report repeated failures to Cynap. |
| `publication_unsettled` | Wait for publication to settle, then read workspace status again. |
| `base_moved` | Pull the current workspace and prepare again against its current base. |
| `workspace_chain_busy` | Read workspace status and resolve the active chain work before preparing again. |
| `app_overlay_present` | Ask Cynap to review eligibility for an overlay-aware release. |
| `no_content_manifest` | Ask Cynap to verify the workspace publication baseline. |
| `install_contract_unavailable` | Update the operator plugin and check the serving release with Cynap. |
| `install_db_inverse_unqualified` | Revise the plan to use qualified effects, or ask Cynap to qualify the inverse. |
| `receipt_missing` | Read the activation and publication status before retrying delivery. |
| `receipt_incomplete` | Ask Cynap to inspect the durable settlement evidence for the Request. |
| `receipt_stale` | Read the approved Request and exact commit again before proceeding. |
| `receipt_ambiguous` | Ask Cynap to reconcile the competing receipts before proceeding. |
| `install_checkpoint_missing` | Prepare and verify a checkpoint for the exact reviewed plan. |
| `install_checkpoint_unverified` | Ask Cynap to verify the checkpoint evidence and signing configuration. |
| `install_checkpoint_expired` | Prepare a fresh checkpoint and obtain a new review. |
| `install_checkpoint_wrong_coordinate` | Prepare a checkpoint for the current Request, release and exact plan. |
<!-- /generated:install-refusals -->

## The person procedure

1. Before claiming, read the connected Org's clean baseline with `workspace_install_eligibility`
   (mode `candidate`). An App-only plan can proceed from an eligible base with `manifest_state: "absent"`. If an ordinary
   schema or cleanup commit must activate first, use the Owner baseline procedure before claiming
   and read eligibility again. Claim through
   `request_operator_transition` with the expected version. Pin the Org, Request id and number,
   returned version, initial base, and original claim reference and expiry from the guard below.
   After a server-verified renewal, record the new version and require the same claim reference.
   Stop on a different holder, unexpected parent or unexpected version. A reconnect keeps the claim,
   its version, expiry and reference. For a reconnect or a lapsed lease, follow
   [Reconnecting and re-claiming](#reconnecting-and-re-claiming).
2. Pull into an empty directory. Use the guard below before the first dry run. Pin the dry-run
   report as the original receipt and pass it with `--resume-receipt` on later invocations. Classify
   all members before submitting any member. The order is fixed: schema → cleanup (first schema
   only) → one `handler` member per automation, sorted by id → App. A fresh schema can require
   schema → cleanup → handlers → App. An existing schema can require schema → handlers → App, or
   handlers → App, or App alone. Route a schema-only plan to the
   separately authorized schema process. For a born Org, compare the proposed first schema with
   the authenticated birth candidate through the baseline path before submitting. An empty plan
   may resume only with an exact `settle` read for the recorded Owner-approved final SHA.
3. Use the dry-run plan file as `claim.final_changes` in a fresh guard. Require the compiler's
   `final_validated: true` before any member is pushed. Apply with the pinned receipt and compare
   Org, parent, version and operation hashes with the plan. Use `/cynap-push --dry-run` for the
   intended member and use the guard again immediately before push. Keep the encoded payload
   below 6 MiB. Stop on any changed path, bytes, parent or claim.
4. **Schema and cleanup steps, if present.** For each, write the Request number, template id and plugin version into
   `change_overview` and include the same identity in the commit message so it is visible on
   `workspace_get_commit`. Rerun the guard below with fresh reads and recheck the
   live claim immediately before ordinary `/cynap-push -m "<message>"`.
   Each unbound push requires its own Owner authorization for the exact SHA. After each activation,
   require that SHA as the workspace base, then pull again and replan. After a schema update
   or cleanup, require exactly the App step, which installs the final suite with the App files it checks.
   After creating the first schema, use the cleanup procedure below.
   If Owner review refuses the first schema commit with “first schema is not the birth candidate”,
   discard the pending commit with `/cynap-discard` and report it to Cynap.
   An entity-adding schema step may leave publication owed with `bootstrap_ownership_unresolved`
   or `bootstrap_zero_solution_schema_invalid` and fence Automation Actions until the App settles.
5. **Handler steps, if present.** Each `handler` member creates the four files of one automation
   (`automations/handlers/<id>/config.json`, `handler.ts`, `preview-input.json` and
   `checks/<id>.check.json`) and nothing else. Push it like a schema step, with the Request number,
   template id and plugin version in `change_overview` and the commit message. Run the candidate
   Preview on the pushed SHA with its committed `preview-input.json` (`/cynap-preview`) and require
   a passing verdict for that exact SHA. A failed or stale Preview leaves the commit unactivated:
   stop, discard it with the Owner, and report. The Owner then activates the exact SHA. Pull and
   replan after each one. A template handler is the Org's own untrusted code once pushed and passes
   every gate an operator-authored handler passes. There is no template exemption.
6. **App step.** Following the same dry-run and apply checks, write `.cynap/change-overview.json`
   using `summarize-your-change`. Submit with `/cynap-push --request <number> -m "<message>"`.
   Use `--request <number>` on the dry run as well and confirm the resolved Request. Rerun the
   guard below with fresh reads and recheck the claim immediately before submitting.
   Then `/cynap-propose <app-sha> --request <number>` to
   prepare proof and propose the exact tree. The Owner approves the proposal in the Request UI.
7. **Activation handoff for each SHA.** Verify the intended SHA is the sole pending commit.
   On `owner_approval_required`, follow the Owner Changes link from `workspace_status`.
   The Owner reviews the exact SHA and grants activation in Changes. Where the existing entrance
   calls for step-up, use `/cynap-activate <sha>` and have the Owner decide. A Request approval
   does not authorize activation. Wait for the Owner without using `--auto`.
8. **Verify and deliver.** Call `workspace_install_eligibility` with
   `{v: 1, mode: "settle", request_id, final_sha: <approved App SHA>}`. Require `eligible: true`, the expected
   Request version, and `evidence.publication.tree_commit_sha` equal to the App SHA.
   A fresh pull and template dry run must return an empty plan. Preserve the owed rows from the original receipt. Use `receipt.activation_ref`
   with `request_operator_transition` and `verb: deliver`, passing the Request id and
   `request_version` as `expected_state_version`. Follow any typed refusal before retrying
   delivery. Read back the Request and confirm `delivered`.

## Guard for every pre-write evaluation

Use `workspace_install_eligibility` with `mode: "push"` on the same authenticated Org connection
before each dry run, apply and push, including the first App-only write. Supply `claim.version`, `claim.next_parent`
(the pulled base reference), `claim.prerequisites` (the ordered, recorded activated schema and
cleanup members) and the original `claim.claim_ref`. Obtain the claim reference once, right after
claiming: call the guard with `claim.prerequisites: []` and no `claim_ref`. A verified claim returns
it as `claim.ref`, on `eligible: true` or on a `publication_unsettled` refusal; pin it and send it as
`claim.claim_ref` on every later guard. Any call with prerequisites but no `claim_ref` refuses with
`request_changed`. Each prerequisite contains its
exact `sha`, `parent`, `effect` and `operations` with `op`, `path` and `sha256`. Verify each
signed commit's author, parent, operations and activation on this Org's chain against the receipt.
Check expiry immediately before writing.

The guard names the first thing that is wrong. `request_changed` means the version or `claim_ref` is
stale. `claim_not_held` means this login does not hold the live claim. `base_moved` means the base is
no longer `claim.next_parent`. `prerequisite_not_adoptable` means a declared prerequisite is not an
activated commit of this claim. `delegation_code_unrouted` means the server met a code it cannot route; its `detail` names it.
Stop on a code this plugin does not describe, and report it.

Proceed on `eligible: true` only with the same verified live claim, expected version and exact base. When
publication is owed, the only continuation is `publication_unsettled` with matching
`continuation.claim`, `tip`, `parent` and a `verified` refusal for
`bootstrap_ownership_unresolved` or `bootstrap_zero_solution_schema_invalid`. Require the tip to
be the next planned member's parent. If activation has just landed and the refusal is absent,
allow up to two fresh read-only rechecks within 30 seconds. Unreadable evidence stops immediately.
Stop when the recheck ends without proof, or on another refusal, changed base or ambiguous SHA.

Record one decision per evaluation in the install transcript with Org, phase, expected parent,
member SHA, observed tip, bounded outcome and reason, backend release and host from the serving
receipt, plugin producer and verifier versions, and the refusal's `correlation_ref` when present.
Keep raw paths, bytes, errors, credentials and customer content out of decision telemetry.

## Reconnecting and re-claiming

A claim belongs to the Org, the operator and their access grant. It does not belong to one login.

**If you are a dispatched agent, stop before any write** on a reconnect, a re-claim, a changed login
or an unexplained Request version. Stop on `claim_not_held` and on `REQUEST_AUTHORITY_UNAVAILABLE`
too. Keep the claim: do not release it. Report the Request number, phase, reason and known SHAs.
Only an explicit redispatch resumes the work, after it checks the live claim, current version,
Request and template against the server. The steps below are for a person and do not authorize a
dispatched agent to continue.

A person continues like this:

1. **Login expired, claim still live.** Run `/cynap-connect`, read the Request, and retry with the
   same version and `claim_ref`. The same access grant is required: a revoked and re-issued grant
   does not hold the old claim.
2. **Claim lapsed or released, Request still claimable.** Claim it again at its current version.
   If the claim response is lost, read the Request first and confirm that you hold the new claim
   before recording anything. Then call the guard with `claim.prerequisites: []` and no `claim_ref`
   to get the new reference.
3. **Prerequisite commits made under the earlier claim.** They cannot be continued from under the
   new one, whether pending or activated. Send the Owner the exact SHAs and stop.
4. **Uncertain App push.** Find the exact candidate SHA and check which Request it is bound to with
   `workspace_get_commit`. If the server cannot establish one outcome, hand off. Pushing the
   identical App step again under the same claim returns the already accepted SHA.

Always push the App step under the current claim. Stop when another person holds the claim, when the
evidence is ambiguous, or when the server no longer offers the contract this Skill needs, for example
after a platform rollback. Keep the receipt and the accepted SHAs.

Keep on the receipt: Org, Request, template id, producer plugin version, the original and the current
claim (id, version and reference), expected parent, prerequisite and App SHAs, and the activation or
handoff evidence.

## Re-entering an install

Use fresh server reads of the Request, its workspace chain and the exact commits. Match the
recorded Org, Request, current claim and expected state version. A serving-compatible plugin
upgrade can continue with the original receipt when `--resume-receipt` verifies the same template
digest. For a receipt created before the digest was emitted, derive the pin from the original
producer's authenticated immutable release and record that release digest on the receipt.
Record the original producer and current verifier versions on that receipt. Stop if the
original bytes or serving compatibility cannot be proved. Run the guard again
immediately before any resumed claim, apply, or push. Adopt a schema or cleanup SHA only if
`workspace_get_commit` shows this install's exact Request, template and producer plugin version,
matching author, parent and paths, and an accepted position or verified activation on this Org's
chain. Stop on a commit bound to another Request or written from another template. A commit with no
Request binding (`request_id: null`) whose identity is incomplete needs the Owner to confirm the
handoff before you adopt it.

To clean up after creating the first schema, save the unmodified structured response from
`workspace_get_commit` for the recorded schema SHA with `stat_only: true` and no path filter.
Verify it is activated and contains the two recorded create operations, for `context/schema.json`
and this install's temporary suite. Keep the response outside the pulled workspace. Add
`--resume-cleanup <schema-sha> <commit-stat-json>` to both the dry run and apply against a fresh
pull at that SHA. Require `checks_cleanup` with just the recorded suite deletion, followed by
`app`. After cleanup activates, prove both recorded signed prerequisites and omit the flag on the next pull. Require exactly the outstanding App member.

| State | Action |
|---|---|
| `claimed` by this operator, live lease | If the verified schema or cleanup SHA is pending, resume its Owner handoff. After activation, replan from the new base. If the verified App SHA is pending, propose it. |
| `proposed` | Wait for the Request decision on the exact App SHA. |
| `approved` | Follow the activation handoff for the approved App SHA, or verify and deliver if it settled. |
| `delivered` | Read back the recorded delivery. |
| `claimed` by this operator, lease expired, or released | Follow [Reconnecting and re-claiming](#reconnecting-and-re-claiming). |
| Claimed by someone else, Request amended, retracted, declined, or approval revoked | Stop and hand off. A new approval request needs explicit Owner instruction. |
| Commit discarded or superseded, unexpected pending SHA, unknown push outcome | Stop. With an uncertain push, report candidate SHAs matching author, parent and paths. Establish provenance before adopting any candidate. |
| Activation in progress | Wait for the recorded SHA. At 10 minutes after materialization without settlement, or on `activation_incomplete`, stop and escalate. Include the bind failure, if available, and all known SHAs. |
| `baseline_required` on a grant-entrance Org | Stop and hand off to platform on-call. Changes-side adoption is pending. Do not use `--reconcile`. |

Report every stop with the Request number, phase, reason and known SHAs. After a clean refusal
before an accepted commit, use `request_operator_transition` with `verb: release` and the
current version to release a claim you still hold. Never release after `claim_not_held`,
`prerequisite_not_adoptable` or `REQUEST_AUTHORITY_UNAVAILABLE`. Escalate a blocked App step after
schema activation immediately to platform on-call with all known SHAs and publication status.
Tell the Owner whether Automation Actions are fenced. Use existing recovery and Owner decisions
before the publication-owed alarm. Never replay an ambiguous write or roll back schema by hand.

## What a template may contain

```
templates/<appId>/
  app.json                                 id (= the folder name), name, description
  README.md                                what it installs, for humans
  merge/schema.additions.json              { entities, relationships } added to context/schema.json
  merge/solutions.entry.json               the App's Solution (solution_id = appId)
  merge/business-map-capability.entry.json its capability row (solution_id = appId)
  merge/portal-record-app.json             optional: its Record App (solutionRef = appId), no actions
  files/checks/<appId>.check.json          the App's checks suite, copied as checks/<appId>.check.json
  files/automations/handlers/<id>/handler.ts           0 to 4 automations, each id starts with <appId>-
  files/automations/handlers/<id>/config.json          mode code_execution, one manual trigger
  files/automations/handlers/<id>/preview-input.json   synthetic Preview input
  files/checks/<id>.check.json                         asserts over that automation's config.json only
```

Nothing else. No flows, bots, Actions with `irreversible_write` risk, rows or seed data. An
automation is all four files or none. `solutions.entry.json.automations` lists exactly the
handler folders. A Business Knowledge document the App needs (for example Bookkeeper's
`context/bookkeeper_business_profile.md`) is never seeded: the README tells the Owner to save it
in the Portal Business Knowledge editor, before the Request is claimed or after it is delivered.
A save between steps moves the base, and the next guard refuses with `base_moved`.

## Upgrade and uninstall

There is no automatic upgrade. The installer only creates: running a newer template against an
installed Org returns `merge_conflict` and writes nothing. A fix reaches an installed Org as an
ordinary operator change under a new Request, with a fresh Preview and the Owner's activation. You
may read the newer template as a reference. The install receipt records the template id, plugin
version and digest.

Uninstalling a template with handlers has no tested procedure yet. Do not install one on a
customer Org. Bookkeeper's server admission accepts only Orgs whose audience is `test`.
