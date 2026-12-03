---
name: configure-customer-ai
description: Use when an org automation, operation, Actor, flow, or code-execution handler needs text generation, structured extraction, classification, or a JEV evaluation.
---

# configure-customer-ai — Customer AI boundary

Customer AI has one platform-owned execution and accounting boundary. Before
authoring a call, explain the funding choice and confirm that the requested
model and operation are available. Do not promise that a configured route is
enabled.

## Explain funding before the user chooses

Read the generated Customer AI paragraph in base context part 5 for payers,
preview spend and current native qualification before selecting a funding mode.

There is **no automatic fallback** between native and BYOK. A provider or
funding failure stays a typed failure; never switch payer to make the call
succeed.

Only a current authenticated human with org billing permission and an audited
confirmation may change funding. An Actor, service token, automation,
operation, prompt, or workspace config cannot select or change the payer.

## What workspace config may declare

`config/ai.json` is intent only. Activation makes it live, the same way flows go live (exact path; needs a `checks/` assertion naming it). It may narrow execution with exact qualified
model references, per-task defaults, and per-call/per-run/per-period ceilings.
The platform intersects that intent with the qualified catalog, the persisted
funding record, entitlements, and mandatory ceilings.

An org whose handlers call `ctx.tools.llm` needs this file. Without it, BYOK calls run
with no `allowedModels` check or org call limits, and native calls are refused.
Readiness reports `config.file.present: false` and `/cynap-push` warns.

**Call `customer_ai_models` before choosing any model id.** It lists priced ids, newest first,
with USD per-million rates and price eligibility. A `native+byok` price applies to either funding
mode. A `byok` price applies only on the org's OpenRouter key. Narrow a truncated search with
`provider` or `query`. Use `customer_ai_readiness_get` to check whether the org's route can run
the model. Push findings for `model_unpriced` suggest priced alternatives.
Start from this shape, with the ids you chose:

```json
{
  "version": 1,
  "allowedModels": ["<an id from customer_ai_models>"],
  "maxOutputTokens": 1200,
  "maxCallsPerRun": 10,
  "maxCallsPerPeriod": 2000
}
```

List every model a handler passes as `model`. Push enforces it: a push that leaves a handler's
static model unlisted, or uses a class keyword such as `fast` while this file exists, is refused
with the handler and line. That includes pushing this file itself: creating it, or dropping a
model, re-checks every handler. `allowedModels` and task `defaultModel`s must be exact, priced ids,
never a class keyword. Add a `checks/` assertion naming
`config/ai.json`, then activate it like any other workspace change. `nativeRoute`
and per-task `tasks` entries are optional.

Config and callers must never supply provider credentials, native provider
endpoints, funding mode, prices, reservation amounts, debit authority, or a
fallback provider list. Keep secrets out of config, prompts, logs, tool
results, and persisted customer AI results. A native model reference is a
catalog identifier, not permission to set `baseURL`.

## Readiness and local testing

Before preview, read the org's admission verdict with `customer_ai_readiness_get`.
Act on the verdict's actor; when the actor is `owner`, hand the Owner `owner_page`.
Test locally with synthetic inputs: `/cynap-test` uses fixtures; `/cynap-dev-ai` records
only your own key reference, and `/cynap-test --real-ai` opts in to real
calls through the trusted parent. Developer provider denials stay local.
Read base context part 5 for the preview carve-out. Do not enable a native route
while authoring config.

## JEV is evaluate-only

JEV is a decision/classification model. Use it only for `evaluate` with the
declared choice or score questions. It remains unavailable until both its SDK
and provider route are qualified. Never substitute a generic chat model for
JEV semantics, and never treat a returned probability as business
authorization. Customer config owns the questions, labels, thresholds, and
business interpretation; the platform validates capability and shape.

## Request identity and upgrades

Native execution requires customer AI protocol 1 and a stable request identity
created once outside transport retries. Legacy keyless bundles remain BYOK-only.
If native execution returns `SDK_UPGRADE_REQUIRED`, rebuild with the current
SDK/runtime instead of retrying, changing providers, or falling back to BYOK.

Use this boundary for every AI-capable entrance: flows, deterministic `llm`
steps, `ctx.tools.llm` from code execution, operations, and Actors. The platform
owns admission, credentials, routing, holds, usage reconciliation, and debit;
the workspace owns business intent.

## One logical call across runs: `dedupe_key`

`ctx.tools.llm.complete(prompt, { dedupe_key: 'job-217124:summary' })` makes the provider call
at most once for that key across runs of the same automation. A later run gets the stored
result. Keyed calls are `complete` only: `extract`, `classify` and `evaluate` refuse a key.
Keyed calls run only for orgs Cynap has enabled; others get `dedupe_not_enabled`.

The key is optional. Do not pass one until the org is enabled: a handler that always passes a
key fails every call with `dedupe_not_enabled`, and the change cannot ship. Without a key, avoid
paying twice for one item the usual way: store each result under its business id (for example
`job:<id>`) and skip ids that are already stored before calling the model. Adding the key later
is a one-line change, so ship without it now. `dedupe_not_enabled` is not a blocker.

- One key names one logical call. A changed prompt or options needs a new key, and reusing a
  key for different content is a permanent `IDEMPOTENCY_CONFLICT` by design.
- The key is 1–200 characters of `A-Za-z0-9._:/-`, case-sensitive, and must carry no personal data.
- `dedupe_in_flight`: another attempt is running or was claimed under 30 minutes ago. Retry
  with the same key and capped backoff (30 s, 2 min, 10 min), then surface the failure.
- `call_in_doubt` and `dedupe_terminal_failure`: the first attempt's outcome is unknown or it
  ended without a result. Do not work around it with a new key, no key, a renamed automation or
  by waiting: each can re-spend. Raise it with `escalation_raise`, naming the key and the run id;
  the platform resolves it. That one item waits. Keep shipping the rest of the change.
- `dedupe_unavailable`: the keyed ledger could not be read; nothing was dispatched. Retry later.
