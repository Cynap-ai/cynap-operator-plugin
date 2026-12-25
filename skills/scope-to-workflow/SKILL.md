---
name: scope-to-workflow
description: Map each operator scope to the workflows it unlocks and the tools each workflow uses. Use when a tool call is refused for scope, or before planning work, to see what your seat can do.
---

# scope-to-workflow — What Each Scope Unlocks

Your seat holds one or more scopes. A higher scope in the same family includes
the lower ones. A tool outside your scopes is not visible to you, so a missing
tool means a missing scope, not a broken platform. Ask the Owner for the scope
instead of working around it.

| Scope | Workflow | Tools |
|---|---|---|
| `workspace:read` | Read the org's workspace: state, files, history and drift, find the Apps and tools it may connect, and pull Build Facts | `workspace_status`, `workspace_tree`, `workspace_get_file`, `workspace_get_commit`, `workspace_diff`, `workspace_log`, `workspace_receipts`, `workspace_drift`, `connection_options_list`, `build_facts_query` |
| `workspace:execute-preview` | Validate a change, build a Fixture render, commit, report check verdicts, discard a commit | `workspace_validate`, `workspace_surface_render_build`, `workspace_commit`, `checks_verdict_report`, `workspace_discard_commit` |
| `workspace:file-activate` | Upload a handler bundle for an accepted commit. Activation itself: run `/cynap-activate` | `handler_upload` |
| `workspace:file-activate` | Prepare the proof a Request proposal needs. Not on your tool list: run `/cynap-propose` | `workspace_prepare_commit_proof` |
| `workspace:file-activate` | Rehearse a lifecycle and start a manual run | `cynap_simulated_lifecycle`, `automation_run_trigger` |
| `workspace:read` + `workspace:request-claim` | Read App install eligibility and the exact approved receipt in an enrolled Org | `workspace_install_eligibility` |
| `workspace:commit` | Commit only: validate, build a Fixture render and commit, with no reads | `workspace_validate`, `workspace_surface_render_build`, `workspace_commit` |
| `workspace:read-ops` | Diagnose runs (see `debug-a-run`) | `runs_query`, `journal_describe`, `journal_query`, `mcp_call_query` (member operators only), `journal_count`, `run_evidence_get`, `customer_ai_readiness_get`, `customer_ai_models` |
| `workspace:read-ops` | Read release evidence, one run's attempted writes, recent runs, org health and saved-query aggregates | `release_evidence_get`, `automation_run_writes`, `automation_runs_list`, `workspace_health`, `operator_saved_query_run` |
| `workspace:propose` | Propose a suggestion, escalate to Cynap, reconcile or start a run | `suggestion_propose`, `escalation_raise`, `automation_run_reconcile`, `automation_run_trigger` |
| `workspace:propose` | Attach an explainer video to a waiting Change (see `explain-a-change`) | `work_media_presign`, `work_media_attach` |

Scope families:

- File family: `workspace:read`, then `workspace:execute-preview`, then
  `workspace:file-activate`. Each includes the one before it.
- Operations family: `workspace:read-ops`, then `workspace:propose`. The
  second includes the first.
- `workspace:commit` stands alone. It does not include any read tool.

The usual operating seat holds `workspace:file-activate` together with
`workspace:read-ops`.

Two tools are never called directly, whatever your scope. The plugin
mints a short-lived credential for each, uses it once and discards it:

- `workspace_activate_chain`: run `/cynap-activate <commit-sha>` or `/cynap-activate --through <commit-sha>`.
- `workspace_prepare_commit_proof`: run `/cynap-propose <commit-sha> --request <number>`.
  It prepares the proof and proposes the commit on a claimed Request in one step.
