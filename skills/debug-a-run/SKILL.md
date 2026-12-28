---
name: debug-a-run
description: Diagnose why an automation run failed, using only the read tools an operator seat holds. Use when a run did not finish, ended failed, or a browser job with an `org:<id>` provider did not log in.
---

# debug-a-run — Find Out Why a Run Failed

You need the `workspace:read-ops` scope (or a higher one that includes it).
Work through the steps in order and stop at the first one that answers the
question. Every value you read here is a closed code or a counter: free text
from the customer's systems is withheld, so never ask the human to paste it.

## 0. Check workspace health and MCP calls

Call `workspace_health` first. For MCP call diagnostics, member operators (tiers 1–2)
may then call `mcp_call_query` with `since`, `tool`, `outcome`, `correlation_id` or
`preview_attempt_id`. Follow `next_cursor` with the same filters. Read the coverage
header: no plane means unknown, an empty page does not prove no calls, and worker
successes are approximate hourly counters excluded from this read. Each read and
refusal is journaled. External operators (tier 3) get `ledger_read_not_admitted`;
use the existing preview status projection instead.

## 1. Find the failing runs — `runs_query`

Call `runs_query` with a `since` bound (and `automation_id` when you know it).
Read each failing automation's failure count and, for a failed run, its
`error_signature` and `error_detail_json`.

- `error_signature` is a short class. A value of the form
  `SESSION_MISSING:<reason>` means a browser job with an `org:<id>` provider
  could not get a session. Go straight to step 4 with `<reason>`.
- `error_detail_json` carries `reason`, `actor`, `provider` and `elapsed_ms`
  for that class. `actor` says who has to act.

## 2. Read the run's journal — `journal_query`

Call `journal_query` for the run's own journal rows (use `journal_describe`
first if you do not know the row kinds). Look at the order of events and where
they stop: a run that never reached its handler fails differently from one that
failed inside it.

## 3. Read the run's evidence — `run_evidence_get`

Call `run_evidence_get` with the run's log id. Read the run status, the
effective runtime budget, the handler hash the run was dispatched with, and the
error class. The handler hash can differ from your current config, so compare
it with the commit you expect before blaming the code.

## 4. Turn the reason into the next step

| Reason | Who acts | What to do next |
|---|---|---|
| `descriptor_not_pushed` | you | Push `integrations/providers/<id>.json`. |
| `descriptor_not_activated` | the Owner | Run `/cynap-activate` on the commit that adds the descriptor; an Owner, an Admin or a person given Approve changes can approve it. |
| `not_enrolled` | the Owner | The Owner enrolls the login in Integrations. |
| `descriptor_digest_mismatch` | the Owner | The descriptor changed since enrollment. The Owner re-enrolls. |
| `connection_not_connected` | the Owner | The Owner reconnects it in Integrations. |
| `credential_missing` | the Owner | No login credential is stored for this provider. The Owner connects it in Integrations. |
| `unverifiable_predicate` | you | The descriptor names no probe the platform can verify a session with. Fix the descriptor. |
| `login_tripped_needs_seed` | you | Automatic logins stopped after consecutive unverified logins. Stop and hand off to authorized staff for human sign-in and verified reseeding. |
| `needs_human_challenge` | you | The login requires human recovery. Stop and hand off to authorized staff for human sign-in and verified reseeding. |
| `login_unverified` | you | The login completed but its session did not authenticate. Check the descriptor, then hand off to authorized staff for human sign-in and verified reseeding. |
| `login_failed` | you | The login did not complete: the vendor refused the credential, or the selectors or `requestedOrigins` do not log in. Check both. |
| `login_cooldown` | retry | A login ran less than the cooldown ago. The next run after the cooldown logs in again. |
| `login_daily_cap` | retry | The daily login cap for this provider is spent. Runs log in again once the rolling window frees. |
| `lease_timeout` | retry | Another run held the login lease too long. Run the job again. |
| `login_timeout` | Cynap | The login engine ran past its wait. Report it to Cynap; do not retry in a loop. |
| `probe_unavailable` | retry | The provider did not answer the session probe. That is an outage, not a login verdict. Run the job again. |
| `ensure_error` | Cynap | The platform failed while ensuring the session, possibly with unknown settlement. Hand off to Cynap; do not infer a challenge hold or retry diagnostically. |
| `unknown` | Cynap | Report it to Cynap. Never assume an Owner action. |

**App install Preview 409 `workspace_setup_incomplete`** is not a run reason, and it is not retryable: the Org's database is not set up for Apps. Hand it off to a Cynap operator, who runs the readiness check for that Org and repairs a `gaps` result under their admin profile. A `blocked` (kernel or shape) or `birth_incomplete` result stops for an RCA and is never repaired by the check.

For WriteUpp, the founder alone performs human sign-in and verified reseeding, including
seed-related reasons. If unavailable, browser jobs wait. The AI operator has no seed path.
Do not request credentials, codes, seeds or exported cookie material. Do not rerun a job
to diagnose a login. A healthy session-row flag or reconnect does not clear a challenge hold.

Settlement and ledger evidence require founder or platform access: join the password
intent/response and `session-ensure.done` by `attemptId`, then check the attempt row.
`settlement:confirmed` with `settledOutcome:challenge` confirms the hold; `unknown` may
have committed, and `pending` charges the budget without establishing a hold. Unknown
settlement alone does not authorize founder sign-in. Follow the platform's WriteUpp
second sign-in step runbook after a challenge/trip hold is confirmed.

### Customer AI admission

For a `customer_ai` failure, read the persisted `reason`, `actor` and `next_step`.
Call `customer_ai_readiness_get` to check its current route state. Follow the
returned actor; for an Owner action, hand off `owner_page`. BYOK remains unchecked.
The table below is parity-tested against the SDK's closed admission vocabulary.

<!-- customer-ai-admission:start -->
| Reason | Who acts | What to do next |
|---|---|---|
| `admitted` | none | no action is required. |
| `not_applicable_byok` | none | unchecked: runtime pays with the org’s key. |
| `funding_incomplete` | owner | the Owner completes native funding setup in Customer AI settings. |
| `route_not_in_org_config` | operator | the Operator declares a route in the org’s Customer AI config. |
| `operator_run_native_spend` | operator | test with /cynap-test on your own key, or ask the Owner to run it. |
| `invalid_request` | operator | the Operator fixes the request schema or bounds. |
| `model_not_allowed` | operator | the Operator adds the model to allowedModels in config/ai.json. |
| `output_limit_exceeded` | operator | the Operator passes an output cap at or below maxOutputTokens in config/ai.json, or raises that limit. |
| `route_not_activated` | platform | the platform activates the qualified route. |
| `route_unqualified` | platform | the platform qualifies the route and checks its model policy. |
| `budget_disabled` | platform | the platform checks its budget policy. |
| `period_limit` | retry | retry after the period window. |
| `operation_limit` | retry | retry after the operation window. |
| `daily_limit` | retry | retry after the daily window. |
| `window_limit` | retry | retry after the call window. |
| `credits_exhausted` | owner | the Owner reviews Billing; top-ups and optional auto-recharge require an active paid subscription. |
| `billing_unhealthy` | owner | the Owner resolves the billing issue. |
| `org_fenced` | platform | the platform checks the org admission fence. |
| `provider_unavailable` | platform | the platform checks the provider limit or binding. |
| `platform_gateway_exhausted` | platform | the platform restores gateway capacity. |
| `own_provider_exhausted` | owner | the Owner tops up their provider account. |
| `semantically_unusable` | operator | the Operator checks the output contract before starting a new logical call. |
| `replay` | none | return the stored result without dispatching again. |
| `RESULT_UNAVAILABLE` | operator | the Operator handles the unavailable result without redispatching this logical call. |
| `IDEMPOTENCY_CONFLICT` | operator | use a new dedupe_key for changed content, or send the original request. |
| `call_in_doubt` | platform | the platform reconciles the existing call without dispatching it again. |
| `dedupe_cancelled` | operator | handle the stored cancellation without redispatching this logical call. |
| `dedupe_claim_fenced` | platform | resolve the same key again; never dispatch using the fenced logical call id. |
| `dedupe_in_flight` | retry | retry with the same key after a delay. |
| `dedupe_terminal_failure` | operator | handle the failure; a new key can re-spend. |
| `dedupe_unavailable` | platform | retry with the same key later. |
| `dedupe_not_enabled` | operator | call without dedupe_key; keyed calls are not enabled for this org. |
| `deadline_expired` | operator | the Operator starts a new logical call with a valid deadline if work is still required. |
| `period_changed` | operator | the Operator starts a new logical call bound to the current period. |
| `committed_authority_changed` | operator | the Operator resolves the current committed authority before starting a new logical call. |
| `preview_authority_changed` | operator | the Operator obtains fresh preview authority before starting a new logical call. |
| `execution_sealed` | operator | the Operator starts a new execution if more work is required. |
| `model_unpriced` | platform | the platform supplies a qualified price row before admitting the model. |
| `route_not_qualified` | platform | the platform qualifies the route and its admitted upstream. |
| `projection_incomplete` | platform | the platform restores complete financial evidence before admission. |
| `budget_exhausted` | owner | the Owner reviews spend and the live allowance; unresolved liability remains reserved. |
| `authority_changed` | operator | the Operator resolves fresh authority before starting a new logical call. |
| `owner_suspended` | owner | the Owner reviews the suspension before enabling new calls. |
| `credential_changed` | owner | the Owner restores the intended credential before starting a new logical call. |
| `adapter_unavailable` | platform | the platform restores the qualified adapter before a new logical call. |
| `request_incompatible` | operator | the Operator fixes message, tool or schema compatibility before a new logical call. |
| `dispatch_admission_refused` | platform | the platform checks the dispatch admission fence before a new logical call. |
| `provider_rejected` | platform | the platform checks the provider rejection without redispatching this logical call. |
| `provider_failed` | platform | the platform checks the provider failure without redispatching this logical call. |
| `org_not_found` | platform | the platform checks the organization identity and erasure state. |
| `projection_drift` | platform | the platform reconciles and repairs the projection before reopening admission. |
| `expiry_incomplete` | platform | the platform drains due reservation expiry before admission. |
| `drift_evidence_changed` | platform | the platform reads fresh projection evidence before attempting to fence. |
| `policy_not_enabled` | platform | the platform checks the current policy state. |
| `expiry_pending` | platform | the platform drains due reservation expiry before repairing the projection. |
| `allocation_closed` | platform | no repair is owed; a late financial fact is recorded as a closure refusal. |
| `outstanding_financial_admission` | platform | the platform drains outstanding financial admissions before completing erasure. |
| `provider_identity_missing` | platform | the platform reconciles the provider identity before finalizing the call. |
| `erasure` | platform | continue the frozen erasure operation. |
| `operator` | operator | inspect the operation before starting a new logical call. |
| `removed` | platform | no action is required. |
| `unknown` | platform | the platform investigates the admission signal. |
<!-- customer-ai-admission:end -->

`model_not_allowed` correction: when the refused model is a class keyword such as `fast`, do not add the
keyword to `allowedModels` (push refuses that too). Change the handler to an exact id that
`config/ai.json` lists. Push now refuses both cases before a run, naming the handler and line.

Use the reason returned by the platform; table order does not select admission. A reason
whose actor is the Owner is an expected state, not a fault: tell the Owner
exactly what to do and stop.

### Automation Action runs

An automation that declares Automation Actions starts only through its action.

| Reason | Who acts | What to do next |
|---|---|---|
| `action_context_required` | you | Nothing ran: the automation was started directly. Call the action instead of the automation. To test the handler, run a preview. |
| `effect_not_current` | the person who asked | Nothing ran: something was published, paused or cancelled after the approval. Ask again and approve the new card. |
| `handler_changed` | the person who asked | Nothing ran: the handler changed after the approval. Ask again and approve the new card. |
| `launch_closed` | the person who asked | Nothing ran: the start came too late and the save was already recorded as not run. Ask again. |
| `relaunch_refused` | the Owner | This run started a second time and was stopped, but the first start may have saved. Do not ask again. The Owner checks the record and settles it on the card. |
| `outcome_unknown` | the Owner | The run ended and nothing proves that it saved or did not. Do not ask again. The Owner checks the record and settles it on the card. |

### A private action that lost a tool

A private action (`execution.result_policy: "private_result"`) may use only a short list of tools. When it lost
one, `mcp_call_query` shows the call with one of these codes:

| Code | Who acts | What to do next |
|---|---|---|
| `private_run_tool_refused` | you | The handler called a tool a private action may not use. Use a listed one: see `author-a-code-execution`, "Private actions". |
| `private_run_replay_unavailable` | retry | The server could not protect the write's replay record, so the write did not run. Run the action again. |
| `private_run_guard_missing` | Cynap | The server could not withhold this run's output, so it ran no tool. Report it to Cynap. |

### A private action that was refused

A refused private action ends its caller's wait at once. The run shows `dispatch_failed` with one of these codes, and
no other detail:

| Code | Who acts | What to do next |
|---|---|---|
| `automation_disabled` | you | Enable the automation, push, pass the preview that switching on needs, and ask an Owner, an Admin or a person given Approve changes to approve. |
| `run_parameters_invalid` | you | The caller's input does not fit the action's parameters. Compare the call with `run_parameters`. |
| `policy_invalid` | you | The call does not match the active action: it changed, or it was not called as an App action. Call it again as an App action. |
| `approval_mismatch` | an Owner, an Admin or a person given Approve changes | Approve the current commit again on the Changes page. |
| `host_not_connected` | Owner | The Owner connects that integration in Integrations. |
| `host_shape_invalid` | you | Repair `execution.http_allowlist`, push, and ask an Owner, an Admin or a person given Approve changes to approve. |
| `owner_suspended` | Owner | Runs are suspended for this workspace or automation. |
| `credits_exhausted`, `billing_inactive` | Owner | The Owner opens Billing: the credits are used up, or there is no healthy subscription. If Billing is healthy, `billing_inactive` means the spend limit, which clears by itself. |
| `browser_session_missing` | you | A login the automation declares does not work. Check that provider's connection. |
| `private_result_requires_locked_org` | Cynap | The workspace is not on the locked network. Ask Cynap; do not retry. |
| `build_unsupported` | Cynap | Private answers are off, or the action needs an image that has none. Ask Cynap. |
| `capability_not_granted`, `release_halted` | Cynap | The grant is missing, or releases are paused. Ask Cynap; do not retry. |
| `run_trust_unreadable`, `code_execution_unavailable`, `private_image_unavailable`, `private_run_not_started` | Cynap | A platform fault, already reported. The refused call is never retried: call the action again later. |

### Locked egress (`broker.egress_refused`)

A locked Org's run reaches the outside world only through the broker, and only the exact hosts in
its run token. A refused call surfaces to the handler as `egress_blocked`; the
`broker.egress_refused` event carries one `reason`:

| Reason | Who acts | What to do next |
|---|---|---|
| `host_claim_invalid` | Cynap | The run token's host list is missing or malformed. Report it to Cynap; do not retry in a loop. |
| `scheme_not_https` | you | Call the host over `https://`. Plain `http:` is never allowed. |
| `port_not_443` | you | Drop the explicit port. Only 443 is allowed. |
| `ip_literal` | you | Call the host by name, never by IP address. |
| `host_shape_invalid` | you | Check the reported `execution.http_allowlist` field and array index. New or changed declarations must already be canonical exact ASCII/punycode hosts; repair the complete exact set, push, and obtain a fresh approval. Ship A permits only unchanged legacy fields against the platform's trusted accepted baseline; a repaired field cannot regress. A locked run also refuses non-exact URL hosts. |
| `host_denied` | you | The host is a platform host that no approval can admit. Use the platform's own tools instead. |
| `host_not_in_claim` | you | The host is not in this automation's `http_allowlist`, or the content that adds it has not been approved. Add the exact host, push, and run `/cynap-activate`; an Owner, an Admin or a person given Approve changes can approve it. |
| `caller_host_header` | you | Remove the `Host` header from the request. The broker sets it from the URL. |

A redirect to a host outside the list is refused the same way, on the redirect's host.

`code_execution_unavailable` on a locked Org names the containment canary's state
(`workspace_status.canary_state`): `never_green`, `stale`, `red` or `unreadable`. None of these is
yours to fix: flows and `deterministic` automations still run. Tell the Owner code is paused on a
platform check and report a `red` or `unreadable` that lasts more than an hour to Cynap.

### Superchat request limit

Superchat calls are limited to 1,000 requests per Org per 5-minute window. A refused request was **not
sent**; the run's earlier requests may have been.

| Code | Who acts | What to do next |
|---|---|---|
| `SUPERCHAT_REQUEST_LIMIT`, `egress_request_limited` | you | The window is full. Retry the refused call after `retryAfterSeconds`, never in a tight loop. Spread a large sync over several windows. Do not re-run the whole run: that repeats every request it already sent. |
| `SUPERCHAT_REQUEST_LIMIT_UNAVAILABLE`, `egress_request_limit_unavailable` | Cynap | The limit's store could not answer, so the call was refused. Retry after 30 s; report it to Cynap if it lasts more than a few minutes. |
| `SUPERCHAT_REQUEST_ORG_INVALID`, `egress_request_org_invalid` | Cynap | The run carried no valid Org. Do not retry; report it to Cynap. |
| `SUPERCHAT_HTTP_STEP_REFUSED` | you | A `deterministic` http step may not call the Superchat API. Use the Superchat tool step instead. |

### Stop a failing automation

A `code_execution` automation that keeps failing can be switched off without a preview.

1. Pull, then set `enabled` to `false` in that automation's live config. Change nothing else.
2. Commit that one file alone: no fix, no note, no second automation. Push it while no other waiting commit changes
   the same automation.
3. Run `/cynap-activate`. An Owner, an Admin or a person given Approve changes approves it on the Changes page.

After it is live every new run is refused. A run that has already started is not stopped. Events that arrive while it
is off are not kept and are not replayed later.

If the push still asks for a preview, the commit does more than switch the automation off, or the live version
differs from your files, for example after a handler rollback. Ask an Owner to press Suspend instead.

Switching it on again is a normal change: it needs a passing preview.

## 5. Queued work, read separately

Queued work is its own step. It reads the queue state of a run that has not
started yet. That read is pending: until it ships, treat "no run row exists" as
"not started" and say so, instead of guessing at queue state.

## Do not

- Do not call `automation_runs_list` for this. Use the diagnosis path above.
- Do not retry a run whose actor is the Owner or Cynap.

For `capability_not_granted`, check the Org grant revision through the founder channel and request the grant while preserving the approved browser intent. For `provider_bound_invalid` or `provider_not_declared`, compare the pinned declaration, effective signed bound and exact provider requested. Use redacted receipts and omit tokens and grant reasons.
