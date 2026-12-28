---
name: summarize-your-change
description: Compose the change_overview argument for workspace_commit — the structured AI-overview the owner sees on their review pane. Use this immediately before every workspace_commit call, after you finish authoring a change.
---

# summarize-your-change — Compose `change_overview` Before You Commit

You are Claude Code (or Codex) acting as the operator. You authored this
change and know its intent first-hand; write the summary yourself. The
platform does **not** re-derive "what changed / why" from your diff — it
only validates, scrubs, and stores what you write. Pass the structured
overview as an argument to `workspace_commit`.

Read `platform-invariants` first if you haven't this session. This skill
assumes you have already finished authoring the change (via
`author-a-code-execution` / `author-a-flow` / `author-a-deterministic-automation` /
`author-a-schema-change`) and are about to call `workspace_commit`.

## What to do

Immediately before calling `workspace_commit`, compose a `change_overview`
object and pass it as an additional argument alongside `changes` / `message`
/ `intent` / `expected_head_sha`:

```json
{
  "changes": { "...": "..." },
  "message": "fix: refresh the invoice-sync stale-token check",
  "intent": "repair",
  "expected_head_sha": "<sha>",
  "change_overview": {
    "what_changed": "Updated the invoice-sync handler's WriteUpp token check.",
    "why": "The prior check accepted an expired token and failed silently.",
    "fix_summary": "Added a re-auth call before the token is used.",
    "touched_automations": ["invoice-sync"],
    "mode": "code_execution"
  }
}
```

## The seven fields

- **`what_changed`** (required, 1-500 chars) — one or two sentences
  describing what you changed, in your own words. Not a diff dump — a
  human-readable summary the owner reads in seconds.
- **`why`** (0-500 chars) — the rationale, inferred from the task you were
  given or the bug you were fixing. If genuinely unclear, write `"not
  stated"` rather than guessing specifics you don't know.
- **`fix_summary`** (0-500 chars) — what the fix/change actually does,
  mechanically. If this isn't a fix (e.g. a new feature), write `"n/a"`.
- **`touched_automations`** (array of strings, up to 50) — the automation
  ids or names you edited (e.g. the `{handler-id}` from
  `automations/handlers/{handler-id}/`). Empty array for a schema-only or
  context-only change that touches no automation.
- **`touched_links`** (optional, up to 24): which touched automation passes
  work to which, as `{ "from": "<name>", "to": "<name>" }`. See "Links between
  automations" below.
- **`intended_outcomes`** (array; see "Intended outcomes" below) — which
  Scope outcome lines this change delivers. Required for a Request-bound
  commit on a build Request that has a published Scope; optional otherwise.
- **`mode`** (required, up to 50 characters — a free string on the wire
  schema, but authored from a closed vocabulary by convention) — the
  authoring mode this change falls under: one of `code_execution`, `flow`,
  `deterministic`, `schema`, or `mixed` (if the change spans more than one).
  Use `choose-the-right-mode`'s vocabulary — don't invent a new label.

## Links between automations

A link means `from` starts `to`, or writes data that `to` reads. The owner reads
it as "Passes work to: <to>" under `from`.

- Use the exact strings from `touched_automations` for both ends. While links are
  present, each entry there must be unique, with no leading or trailing space.
- `from` and `to` must differ, and a pair must not repeat.
- Leave `touched_links` out when the automations do not hand work to each other,
  or when you are not sure. A wrong link is worse than none.
- Before you write it, run `/cynap-tools workspace_commit`. If `change_overview` in
  that schema does not list `touched_links`, leave it out: an older backend drops it
  without telling you.

```json
"change_overview": {
  "what_changed": "The invoice sync now hands each new invoice to a separate check.",
  "why": "Mismatched totals were found only at month end.",
  "fix_summary": "Added the check and made the sync start it.",
  "touched_automations": ["invoice-sync", "invoice-verify"],
  "touched_links": [{ "from": "invoice-sync", "to": "invoice-verify" }],
  "mode": "code_execution"
}
```

## Intended outcomes

`intended_outcomes` is an array of `{ "outcome": "<what the change delivers, in your words>",
"scope_lines": ["<scope outcome line id>", ...] }`.

- Each entry cites at least one **outcome line** of the Request's latest published Scope
  (`request_get` returns the Scope with its line ids). Cite only lines from the Scope's
  **outcomes** section: an id from an exclusion, assumption or open question is refused
  like an unknown id.
- The array and each entry's `scope_lines` hold at least one item on a Request-bound build.
  The check runs at `propose`, against the Scope version that is latest then. If the Scope is
  republished after your commit and a cited line no longer resolves, re-commit with fresh ids.
- This is the **Intended outcome** the owner reads on the review pane (shown as the Scope
  line text). It is not the private `stated_intent` you gave `request_discover`.
- Never put a row value or an `*_id`/`*_ref`-shaped token in `outcome`; the `scope_lines`
  key is the only place line ids belong.

```json
"intended_outcomes": [
  { "outcome": "Invoices now re-authenticate before sync.", "scope_lines": ["<outcome-line-id>"] }
]
```

## The hard rule: NO PHI, NO row values, NO entity instances

**Every field is free text you write — never quote or paraphrase actual
customer data into it.** Do not put a patient/customer name, an invoice
amount, a phone number, an address, or any other row-level VALUE into
`what_changed`/`why`/`fix_summary`. Describe the STRUCTURE of the change
("the invoice-verification handler", "the patient schema"), never an
INSTANCE of it ("patient John Doe's invoice #4021").

The backend independently scrubs the overview for a leaked
`*_id`/`*_ref`/`subject*`-shaped token (e.g. `patient_id`, `invoice_ref`)
before it's stored, and rejects the WHOLE overview if one slips through.
"When an overview is missing or rejected" below says what that does to the
commit. Write clean the first time rather than relying on the scrub as a
safety net.

## When to send `request_id`

`request_id` is a **separate, optional** argument on the same
`workspace_commit` call. Send it **only** while you are implementing a Request
you have **already claimed** — it binds this commit to that Request, so the
owner's audit trail records which Request, claim, credential and grant
authorized the change.

- **Omit it** for an ordinary commit that is not against a claimed Request.
- It is **not an idempotency key.** It never dedupes, never replays, and never
  makes a repeat commit a no-op. Do not generate one, and do not reuse one
  from an earlier commit to "retry" this one.
- Your live grant must carry **both** `workspace:commit` and
  `workspace:request-claim`, and must hold that Request's claim. If it does
  not, the commit is refused with `REQUEST_AUTHORITY_UNAVAILABLE`. Do not release
  the claim because of that refusal. A dispatched agent stops and waits for an
  explicit redispatch; a person reconnects and retries under the same claim.

A Request-bound commit with an overview looks like this:

```json
{
  "changes": { "...": "..." },
  "message": "fix: refresh the invoice-sync stale-token check",
  "intent": "repair",
  "expected_head_sha": "<sha>",
  "request_id": "<the-request-you-claimed>",
  "change_overview": {
    "what_changed": "Updated the invoice-sync handler's WriteUpp token check.",
    "why": "The prior check accepted an expired token and failed silently.",
    "fix_summary": "Added a re-auth call before the token is used.",
    "touched_automations": ["invoice-sync"],
    "mode": "code_execution"
  }
}
```

## Sending the overview through `/cynap-push`

For a commit via `/cynap-push`, write the finished `change_overview`
object as JSON to `.cynap/change-overview.json` in the workspace directory before running
the push. `/cynap-push` forwards that object on `workspace_commit`, validates
nothing itself, and deletes the file after a successful commit. The one exception: if the
connected backend does not list `touched_links`, the push sends the overview without the links,
says so, and keeps the file. Rewrite or delete it before the next push. Invalid JSON stops the push
before any commit. Fix the file before making a Request-bound push.

For an App install, submit the App step with `/cynap-push --request <number>`. The push
requires the overview and looks up the Request id in the connected Org. The server
validates the overview, including Intended outcomes when the Request has a published
Scope. Follow the `install-an-app-template` skill for the full procedure.

## When an overview is missing or rejected

There is no retry and no separate call to make later: the overview travels on
the SAME `workspace_commit` call or not at all.

- **Any commit:** a shape error (an unknown key, a bad link, a field over its
  limit) refuses the call at input and nothing is committed. Fix it and commit again.
- **A Change that needs approval:** a missing overview, or one rejected for its
  content (a leaked token) or its size, refuses the commit with
  `change_overview_required`. Nothing is committed.
- **An exempt commit** (notes, tests and other commit-only files, or
  `/cynap-push --rebuild`) may leave the overview out. If you send one and it is
  rejected for its content or size:
  - bound to a Request, the commit is refused with `CHANGE_OVERVIEW_INVALID`;
  - not bound to a Request, the commit lands with `overview_warning` (for example
    `overview_too_large`) and no overview, so the approver sees "Change summary not
    yet available."

The whole overview shares a small size budget with the commit's Request record, and
links use part of it. If you get `overview_too_large`, trim the links first.

## Checklist

1. Finish authoring the change (config/handler/flow/schema file(s)).
2. Compose `change_overview` — no PHI/row values, `mode` from the closed
   vocabulary, `intended_outcomes` citing Scope outcome lines on a Request-bound build.
3. Pass it as an argument on the SAME `workspace_commit` call — never a
   separate tool call, never after the fact.
4. If you genuinely can't summarize honestly (e.g. an automated/scripted
   commit with no real authoring intent), it's fine to omit the field
   entirely rather than write a vague/generic placeholder.

## Inspect and develop an existing Request

Use the native Operator Request tools before authoring against a Request:
`request_get({ id })`, `request_timeline_query({ request_id })`, and, when needed,
`request_query`. The connector composes a separate Request-family token with
`workspace:request-claim`; workspace or operations scope alone never grants these reads.
An external Operator needs that exact active grant. If the tools are absent, report
an unavailable Request catalog; do not file a duplicate or use Business credentials.
The read-only script runner does not acquire this family.

Development begins with `request_operator_transition` using `verb: claim` and the
version returned by `request_get`. Read back the resulting state and timeline.
The server binds the claim to verified CLI credential/consent provenance. An uncertain
identical claim replays idempotently; a competing holder or incompatible stale version
refuses. A claim is implementation authority, not Owner approval or paid-quote acceptance.

Right after a successful claim, and before authoring, follow the `request-discover` skill: it
calls `request_discover` once and tells you how to treat what comes back.

Prepare the Request proposal with `/cynap-propose <tip-sha> --request <number>` after accepting the complete lineage. The Owner reviews and grants that proposal in Changes. Wait for the platform to confirm delivery.

Same-org owner-operator, non-owner internal Operator and granted external Operator share
this scoped read/claim entrance, not an identical fulfillment lane. The owner-operator
can author Owner-class paths and approve their own exact commits on the Changes page. A non-owner
internal Operator has only Operator/shared authoring classes. An Admin or a person given Approve changes among them approves ordinary
Changes; Request commitment and the changes only an Owner approves (`platform-invariants`) need the Owner. An external Operator remains bounded
by its live grant, separate commit permission and external data/PHI fences; it cannot
self-activate. The Request-bound simulated-lifecycle lane requires same-person customer-Operator
lineage and refuses external authority. The separate requested-build command lane
requires an external Operator with its exact live grant; an owner-operator cannot call
it just because it appears in the Request catalog. External proof preparation freshly
checks the live commit-and-claim grant and existing execution/data fences. Inspect each
stage's contract before promising end-to-end delivery; claiming never bypasses quote,
funding, proof, Owner approval or activation gates.

## When text is not enough

If the Owner will find the Change hard to follow from text, the `explain-a-change` skill makes a short
captioned video from this overview. It is optional and runs after the commit, before `/cynap-propose`.

## Criterion report

Read the acceptance-criterion IDs from the Request Scope view. Add optional `proves: ["c1", "c2"]`
to existing checks assertions; several assertions can map to one criterion. Keep IDs for unchanged
meanings. A changed or retired criterion needs a new ID. Unknown or unrelated IDs are inert.
Prepare platform proof before proposing. The receipt binds the exact Scope, commit, resultant
bytes and criterion-report digest; consume recomputes them before mutation. A pre-trace proposal
requires fresh preparation and Owner approval. Local reports remain diagnostics.

Describe this as an activation check the operator mapped to the criterion. Say “Check passed”;
never claim that a configuration check proves a realized business outcome. Uncovered criteria
remain prominently incomplete and do not veto activation. `allow_absent` bypasses are uncovered.
Do not put operator-authored criterion statuses into `change_overview`; Intended outcomes continue
to cite Scope outcome lines. Use the server-derived `criterion_report`.
