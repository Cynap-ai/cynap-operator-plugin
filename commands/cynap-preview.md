---
description: Preview a code_execution handler at a committed workspace SHA on data copies.
argument-hint: "<automation-id> <commit-sha> | status <attempt-id>"
---

# /cynap-preview

Run a handler preview for this exact automation and commit. The plugin's pinned org identity
supplies `orgSlug`; the command sends `{orgSlug, automationId, commitSha}` to the backend.

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-preview.mjs" $ARGUMENTS
```

The command prints the attempt id and polls until its verdict. If another preview holds the
org's slot, this attempt reports `waiting` and its queue position. It waits through the server's
queue deadline, then through the promoted run's lease plus a 60-second verdict grace.
`preview_queue_full` means the org already has ten waiting attempts. Older clients receive
`preview_running`; update the plugin to use the queue.
If the wait ends before a verdict, use `/cynap-preview status <attempt-id>` to read that
attempt once. Do not start another attempt to check the original one's progress.
`preview_not_found` means the attempt is not in this org or its verdict has expired.
A gateway timeout, a 502 from the proxy or a 503 `auth_dependency_unavailable` during the poll
says nothing about the attempt, so the poll keeps going through up to five of them in a row.
Any pending commit can be previewed, not only the newest one. A commit that only switches one automation off
(`enabled: false`) needs no preview: run `/cynap-activate`. A `superseded` result names its reason
and prints the next step. `key_changed` means the commit is no longer on the accepted chain, its
handler inputs changed, or your claim on the Request ended (released, lapsed or taken again) before
the run started: run `/cynap-status`, then preview the automation at the pending commit that carries
it. If your claim ended, claim the Request again before you propose. On pass, re-read `workspace_status` and follow its activation
`next_action`. A pass reports counts and effect kinds only. A failure reports the
typed verdict code and its closed facts: `failureLocation` (the error class and
`handler.js` line where the candidate threw) and whether the baseline, the accepted
code on its own copy, failed too. A baseline that failed too means the failure may
not come from this commit. A baseline that succeeded but whose effects could not be
compared (`diff_unavailable`) did not fail: look at what this commit changed. A
`capture_tool_failed` or `preview_egress_unavailable` verdict also lists `faults`: `tool_error:<tool>:<thrown|result_error>`,
plus `<rejection_code>:<tool>` (e.g. `batch_too_large:knowledge_store_batch`) when the tool
refused the request for a fixable reason, and says when the same tool failed on the baseline
too. A GET or HEAD the vendor answers 4xx does not fail the preview when the baseline got the
same status from the same address: the handler's own handling of it is trusted. The first version
of an automation has no baseline, so there an expected 404 always fails: activate it first with a
preview input that avoids the 404. A read answered 429 or 5xx fails `preview_egress_unavailable`:
preview again. `dispatch_capacity_busy`, `dispatch_policy_missing` and `copy_create_failed` mean the
handler never ran, so they say nothing about the commit and an earlier pass stands. `blocked on` names
the integration whose run slot was taken. Follow the printed step once; do not preview in a loop, because
each try competes with live runs. No error text or payload is ever shown. Never print row
data from a preview copy.

Browser handlers (`capabilities: ["browser"]`) preview like any other handler: the vendor session never enters the preview VM, page loads use it server-side, and every write is captured. Activation needs a pass. After a pass, run `/cynap-activate <commit-sha>`; any captured write is listed on the Changes page for approval.

`handler_unproven` on activation calls for `/cynap-preview <automation-id>
<commit-sha>` on the exact committed handler bundle. `preview_unavailable`
means preview admission is closed; the commit itself can be valid, but it
blocks the strictly ordered chain. Stop and report the commit SHA and refusal
instead of retrying. If the chain is frozen, a platform admin must unfreeze
it; there is no operator unfreeze route. A `baseline_required` next action
means a live file differs from the recorded live version, or has none, and has no operator
repair yet: stop and hand off to platform on-call with the listed paths.

An existing check edit bundled with a runtime change fails
`gate_change_not_alone`. A managed path without a pending exact-path
assertion fails `checks_uncovered_path` at activation. Ship the check change
first, or add coverage before committing the runtime change.
