# Bookkeeper

Prepares price quotes and payment requests as `commercial_document` records in the Org's own
database. Not a tax document: never a tax invoice or a receipt. No provider is contacted and no
money moves.

**Held to test Orgs.** The server admits this template only into an Org whose
`organization.audience` is `test`. A request, push or activation for any other Org refuses
`app_held` with zero accepted commits. The hold stays until Cynap releases it for other Orgs. Use fictional data only.

## What it adds to an Org

| Org path | From | How |
|---|---|---|
| `context/schema.json` | `merge/schema.additions.json` | the `commercial_document` entity appended |
| `solutions.json` | `merge/solutions.entry.json` | one `bookkeeper` Solution appended, selecting App `bookkeeper` and owning the entity and both automations |
| `context/business-map-capabilities.json` | `merge/business-map-capability.entry.json` | one capability appended; the file is created when absent |
| `automations/handlers/bookkeeper-documents-read/` | `files/automations/handlers/` | `config.json`, `handler.ts`, `preview-input.json` |
| `automations/handlers/bookkeeper-documents-write/` | `files/automations/handlers/` | `config.json`, `handler.ts`, `preview-input.json` |
| `checks/bookkeeper-documents-read.check.json`, `checks/bookkeeper-documents-write.check.json` | `files/checks/` | each handler's own suite, created with its handler |
| `checks/bookkeeper.check.json` | `files/checks/` | the App suite, created by the App commit |

No Record App, flow, bot or seed data. `portal/config.json` is never touched.

## Installing

Follow the `install-an-app-template` skill. The planner orders the commits: schema, a checks
cleanup when the schema was the Org's first, one commit per handler sorted by id, then the App.
Each handler commit needs its own Preview and the Owner's activation before the next step.

## Before you install: the business profile

Every quote states the Owner's trading name, payment instructions and VAT choice. They come only
from the Business Knowledge document `context/bookkeeper_business_profile.md`, which **the Owner
writes and saves in the Portal Business Knowledge editor**. The template does not seed it and the
operator never writes it.

```text
Trading name: <up to 200 characters>
Payment instructions: <up to 500 characters>
VAT: included
```

Use `VAT: excluded` for VAT-exclusive prices. A quote preview without exactly one valid VAT line
refuses `bookkeeper_refused:not_ready:vat_required`. Payment requests do not need it. Bookkeeper
states the Owner's choice and calculates no VAT.

**When to save it:** before the Request is claimed, or after it is delivered. A save between
steps moves the workspace base and the next guard refuses `base_moved`. Until the profile exists
the App is installed but refuses `not_ready`. That is a correct state, not a failed install.

## Actions

| Automation | Action | Tool name | Risk |
|---|---|---|---|
| `bookkeeper-documents-read` | `preview_quote` | `bookkeeper_preview_quote` | read |
| `bookkeeper-documents-read` | `preview_payment_request` | `bookkeeper_preview_payment_request` | read |
| `bookkeeper-documents-read` | `list_documents` | `bookkeeper_list_documents` | read |
| `bookkeeper-documents-read` | `get_document` | `bookkeeper_get_document` | read |
| `bookkeeper-documents-write` | `create_quote` | `bookkeeper_create_quote` | reversible_write |
| `bookkeeper-documents-write` | `create_payment_request` | `bookkeeper_create_payment_request` | reversible_write |

**Every save waits for the Owner.** Both writes declare `decision_deadline_hours: 72`. The Owner opens a card that
shows every argument, approves it, and the write runs once with exactly those arguments. An approval after 72 hours
is refused. `create_payment_request` requires `counterparty_name` and `payment_destination`, and `counterparty_email`
when the quote has one, so the card shows who is billed and where the money goes. Copy all three from the preview's
plan. The write returns only `outcome` and `document_id`: read the document with `get_document`.

Reads and writes live in two automations because a read action needs every `allowed_tools`
entry of its automation to classify read.

**`check_ready` is Preview-only.** Each handler's committed `preview-input.json` calls
`check_ready`. It is in no `mcp_exposure.actions`, so it has no public tool. An automation that
declares actions refuses every direct start, so only an isolated candidate Preview reaches it.
The read config also sets `execution.result_policy: private_result`. The write config must not:
a private action cannot wait for an approval. The read check proves the document lookup returns zero
rows for a fixed probe id. The write check also resolves the `commercial_document` table through
the schema registry and refuses unless every written column exists. Neither writes anything.

## Rules the handlers enforce

- Inputs are strict: unknown keys refuse `unknown_input_key`.
- Currency allowlist with fixed exponents (ILS, USD, EUR, GBP = 2; JPY = 0). Amounts are positive
  integer minor units, a quote's `total_minor` must equal the sum of its lines, and one artifact
  is capped at 1,000,000 major units.
- Preview returns the normalized plan and `plan_digest`. Commit recomputes it and refuses
  `digest_mismatch` on any difference.
- An input `payment_destination` that differs from the profile refuses `destination_mismatch`. On a
  payment request, a billed name or email that differs from the quote's refuses `counterparty_mismatch`.
  Both refuse before anything is written.
  The document the Owner saves in the editor wins; an operator-pushed `.json` is read only
  without one.
- `operation_key` is persisted with a unique index. Same key and same plan replays the first
  record; same key with anything else refuses `operation_key_conflict`.
- A payment request refuses `quote_not_found`, `quote_foreign`, `quote_already_requested`,
  `amount_exceeds_quote` and `currency_mismatch`. The quote is claimed with a CAS update
  (`payment_request_id IS NULL`, `rowsAffected === 1`).
- Every refusal throws `bookkeeper_refused:<code>`, so the run ends failed. Platform errors map to
  `credits_exhausted`, `subscription_lapsed` or `tool_call_refused`. A write that lands nothing
  ends `write_not_applied`.
- Logs carry the action, an outcome code and at most one document id.

Check the amount, VAT wording and payment instructions before copying `quote_text` to the
customer. The App sends nothing. The approval digest covers the plan only, and the saved record
cannot establish which wording was sent. The handler returns the text in the run result and
keeps it out of its own log messages.

## Upgrade

There is no automatic upgrade. Running a newer template against an installed Org gives
`merge_conflict` and writes nothing. A fix reaches an installed Org as an ordinary operator
change under a new Request. Proofs: `proofs/bookkeeper/`.

### Upgrading an installed Bookkeeper

An install from before the approval card answers `action_unavailable` when someone calls
`bookkeeper_create_quote`, because its write config still sets `result_policy: private_result`. Fix it
with three changes under one new Request, in this order. Each one goes live before the next, because
the platform refuses a change to a check together with the code it checks (`gate_change_not_alone`).

1. In `checks/bookkeeper-documents-write.check.json`, remove only the assertion on `$.execution.result_policy`.
2. Replace `handler.ts` and `config.json` of `bookkeeper-documents-write` with this template's.
3. Replace `checks/bookkeeper-documents-write.check.json` with this template's.

Then compare the live handler hash with the template's before the Owner grants the right to approve.
The read automation does not change.
