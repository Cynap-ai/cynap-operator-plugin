---
name: platform-invariants
description: Read before authoring anything for a Cynap org — the compiles-but-breaks constraints that every automation, handler, flow, and schema change must satisfy regardless of mode.
---

# platform-invariants — Compiles-But-Breaks Constraints

You are authoring config/code for exactly ONE customer org's directory. This
skill is the shared digest every other authoring skill (`author-a-flow`,
`author-a-code-execution`, `author-a-deterministic-automation`,
`author-a-schema-change`) assumes you have read first. It is self-contained
and authoritative enough to act on — treat the rules below as the rules, and
when the workspace cannot answer a business question, ask rather than guessing.

Customer-read files must contain no internal ticket or document identifiers,
invariant codes, vendor datastore/runtime names, raw internal table names,
platform-only package names, or placeholder text describing internal safety
rules. This applies to Markdown, SQL comments, and display text in JSON
(names, descriptions, roles, labels, titles, and summaries). Use customer
language; keep internal references in private engineering records.

## Lifecycle: automatic until activation

Everything before activation is a draft. Run it automatically and never ask the human in chat:
`/cynap-connect`, pull, editing workspace files, `/cynap-checks`, `/cynap-test`,
`/cynap-render` (a Fixture render of a Surface on invented sample data; it writes nothing),
`/cynap-push --dry-run`, `/cynap-push` (a push commits to the org's accepted chain; it is a draft,
not a deploy, and nothing reaches customers until activation), `/cynap-preview`, `/cynap-status`,
plugin update and reload (installed automatically at session start; never ask the human to approve either), and any read-only MCP call. When a step refuses, fix the cause and retry
yourself using the printed `next:` line.

Production is `/cynap-activate`. Run it when the work is ready; the approval is one click on the Changes page,
so do not ask in chat before running it. Run it in the background, then tell
the human the approval is waiting for them, and in the same message report what will go live (commit, files, irreversible effects).

**Who approves.** An Owner, an Admin or a person given Approve changes, except the changes only an Owner approves. One such commit makes
every commit approved with it need an Owner. A commit needs an Owner when:

<!-- generated:owner-only-changes — do not edit; run scripts/build-owner-only-changes.mjs -->
- `request_bound`: it belongs to a Request.
- `external_author`: an external operator prepared it.
- `sender_bindings`: it changes which people a bot recognizes (`communication/sender-bindings.json`).
- `ai_budget`: it changes the AI budget (`config/ai.json`).
- `gate_change`: it changes, replaces, deletes or renames an existing check (`checks/`).
- `public_route`: it changes a website chat or an email address (`communication/webchat/` or `communication/email/`).
- `unclassified`: Cynap could not tell whether it is one of the changes only an Owner approves.
<!-- /generated:owner-only-changes -->

A baseline also needs an Owner. `workspace_get_commit` lists a pending commit's reasons in `owner_only_reasons`; an empty list means an
Admin or a person given Approve changes may approve it too. Put such a change in its own commit, after the ordinary ones, so they can approve the rest.

A handler that logs into a vendor site the platform has no built-in provider for declares
`session_providers: ["org:<id>"]` plus an `integration-provider` descriptor. The Owner enrolls the
login in the portal after activation; the handler never holds the password (see
`author-a-code-execution` § "Browser job against the org's own login site").

Stop and ask the human only for a genuine business decision the workspace cannot answer, a refusal
with no `next:` route, or anything destructive outside the workspace.

## Done, and what counts as a blocker

A change is **done** when its commit is activated and the first real run after activation used the
new handler (its run evidence names the new hash) and reached the outcome you built for. A
pushed draft, a passing preview or a report is progress, not done. Carry the work to done
yourself: push, preview, run `/cynap-activate`, then check the first run.

A **blocker** is a refusal you actually received from a tool or command. Quote its code and
message, and follow its `next:` line if it has one. These are **not** blockers, so keep going:

- A missing document, guide or "documented contract" for something. Read the authoring skill
  that covers it (the recipes in `author-a-code-execution`, `configure-customer-ai`) and try it.
- A missing guarantee, such as "no proof the preview costs nothing". Preview within the
  spend limits below and report what it cost.
- A gap you expect, but have not hit. Build the change; if a tool refuses, that refusal is the
  blocker.
- A platform improvement that would make the change nicer. Note it as a follow-up at the end of
  your report and finish the change without it.

Before you write "the platform has no way to do X", name the tool or skill you checked and what
it returned. An absence you did not probe is a guess.

**Spend.** A preview or a manual run calls the org's AI within the limits in `config/ai.json`
(calls and tokens per run). That is the approved budget: run it without asking. After it
finishes, report the AI calls it made. Ask first only for something that would exceed those
limits, such as many runs in a loop.

When you do stop, end with exactly one next step, who owns it (you, the Owner or Cynap), and the
command or approval it needs. Do not end with a list of preconditions for someone else.

## Platform-owned vs operator-declared settings

> "Files you author in the workspace declare business intent. They do not own
> platform decisions."

This governs every file you author. Concretely:

- A config field is either an **Intent** (you request a value, the platform
  resolves the effective one) or a **Forbidden customer decision** (you
  cannot declare it at all — e.g. `execution.max_concurrent`, how many
  `code_execution` runs your org may have at once).
- If a field is not covered by the rules here and it would affect platform
  resources, tool grants, concurrency, scheduling, provider routing,
  credentials, or isolation, it is not yours to set — flag it as platform
  work.
- Enforcement is **layered**, never single-point: (1) the schema check rejects
  unsafe config at commit time, (2) a check after activation re-validates the
  deployed config before applying side effects, (3) the platform
  validates/clamps/strips/rejects at load time. A file you author that
  clears the first check but would be silently clamped at runtime is not
  "done" — check what the effective value becomes, not just what parses.

## Where business data belongs — the org's data model, not platform plumbing

Before adding ANY new field or table, ask:

> *"Would the customer's ops lead query this in their portal dashboard?"*
> — yes → the org's own data model: an **entity field** or an
> **observation**; no (platform plumbing the customer never sees) → keep
> it out of the org's data model.

**Common trap:** a `message_id` or timestamp from a business communication
(e.g. a DM sent to verify an invoice) is NOT automatically platform plumbing
just because it looks like "communication state." If it anchors a real
business event the customer's ops lead would ask about ("who responded
fastest to a verification request?"), it is a field on the entity itself
(e.g. an invoice's outbound-message id and sent-at timestamp — the canonical
example), never left out of the data model. Only pieces the customer
genuinely never sees — webhook→identity pairing, agent session IDs,
automation run ledgers — are platform plumbing. You are authoring
customer-org config; platform plumbing is not yours to author at all — but
this test should shape whether you put a field on an entity/schema vs.
leaving it out of scope entirely.

| Where | What belongs | What does NOT belong |
|---|---|---|
| **The org's data model** (the org database) | Business knowledge + lifecycle events: entities, observations, context_documents, entity_schemas, pipeline stages, enrichment. Business-level communication events as entity fields. | Platform plumbing, auth sessions, run-runtime instance state, webhook identity pairing |
| **Platform-owned internals** (NOT something you author into) | Platform operational state: users, orgs, billing, integration creds, run-runtime instances, webhook→identity resolution, automation run metadata | Business knowledge or business lifecycle events, even ones with a `message_id` |

## Outside events have no order, and can arrive late

Events from a connected tool or a custom webhook wait in a queue and are processed several at a time.

- **No order is promised.** Two updates for the same contact can be processed in either order.
- **A late retry is possible.** An event that failed is tried again, minutes later, and a person can replay it days later.

So an automation that applies stored events to a record must compare the event's own date with the date already on the record, and skip an event that is older. The order in which events were stored is not enough.

A run that is missing from the webhook routing evidence does not prove that nothing was sent: that evidence is best-effort and can fail in the same outage. And a run that says `failure` can still have its event stored, because a landing is retried after its run ended.

## Do not add customer-specific shapes or code to platform types

- **Platform types stay shape-agnostic.** Platform types (`UserIdentity`,
  `CynapContext`, pairing rows, integration definitions, automation metadata)
  stay shape-agnostic across every org. You will never add an org-specific
  named field to one of these — that is platform work, out of scope for this
  authoring surface entirely. If an authoring task seems to require it (e.g.
  "the handler needs `ctx.identity.clinician_id`"), the correct answer is:
  pass it inside `input`, resolved upstream (see `author-a-code-execution`
  for the `channel_sender` pattern) — never propose a new field on a platform
  type.
- **Business logic lives in your workspace config.** Business logic,
  classification rules, pricing/commission math, template maps, state
  machines — anything describing how *one specific customer's business
  works* — belongs in the config you are authoring, never in platform code.
  You are already authoring inside the customer org directory, so this
  mostly just confirms you're in the right place; it also means don't propose
  backend changes as part of an authoring task.
- **A new platform capability is a separate deliverable.** If an authoring
  task genuinely seems to require a new platform primitive (not just customer
  config), that is a *different, cleanly-scoped* deliverable with its own
  generic-guarantee + own-tests requirements — flag it as a platform-work
  follow-up, do not fold it into your customer-config change. "Genuinely"
  means you tried the config route and a tool refused it (see "Done, and
  what counts as a blocker"). Finish and ship every part of the change that
  does not need the new primitive.

## Adding platform tools is not authoring work

Adding a new MCP-level tool is platform work, not authoring work — flag it. A
**sub-tool** reachable through `knowledge_query_data` is a smaller platform
change, but still platform work: it needs its own allowlist entry and a
parity test on the platform side. Flag either as a platform follow-up rather
than attempting it from the org directory.

## AI calls use the customer AI boundary

If a flow, automation, operation, or Actor needs an AI call, read
`configure-customer-ai` before proposing config. Workspace files may narrow
model/task intent, but provider routing, credentials, funding, prices,
reservations, and debits remain platform-owned. Explain native versus BYOK
billing to the user before asking them to choose.

## Access control is the platform's job

All access facts — who the caller is, what their org allows, and the scope
they act in — are resolved by the platform, not by anything you write. If an
authoring task promises "user A can only see rows they own," the only
structural mechanism is the scope-token primitive (`subject_scope`) —
**prompt discipline is not access control** and must never be presented as
such in your authoring output. See `author-a-flow` for the `subject_scope`
config field.

## Automation Actions: declared by you, floored and decided by the platform

An action's `risk` is a declaration the platform checks, never a grant. The platform computes the floor from the
tools the action reaches and refuses a lower class at commit; it never infers `money` downward. Who may call an
action is an Owner grant, and a non-read action only runs after an Owner settles its decision. Do not model an
approval, a "can run this" flag or a caller identity in config or input: `trigger_data.caller` is platform-written.
See `author-a-code-execution` for the `actions[]` shape.

Actions publish on activation. Once the activated commit's tree is published, the Org's catalog equals what its
config declares: a new action appears, an edited one is revised, and deleting an action (or removing its automation
or Solution from `solutions.json`) retires it. Until that publication lands, every action of the Org is refused
with `catalog_pending`. Actions are refused while `head_state` is set or `publication.tip` differs from
`publication.tree_commit_sha`; a waiting commit alone does not refuse them. If it stays refused, `workspace_status.publication.last_refusal_code` says why:

- `selected_workspace_tree_unprovable` — the chain cannot prove the tree from its first commit. This
  workspace needs a baseline before it can publish. Do not start one and do not ask the Owner for one. Cynap
  has to approve it for this workspace first. Contact Cynap. After that approval, the Org Owner runs
  `/cynap-push --baseline` once; the server assembles a byte-identical baseline commit of the live tree, and
  the Owner approves it in the portal review pane. Never hand-build a commit that puts every
  file: only the server-assembled baseline is recognized. `--baseline` is the first checkpoint only; drift
  (`baseline_required`: a live file differs from the recorded live version, or has none) has no operator repair yet: stop and hand off to platform on-call.
- A claimed App install uses the `operator` seat and the exact readiness guard in
  `install-an-app-template`. The capability file is Owner-class. The App step omits it and
  publication marks uncovered Solutions capability owed under `owner-capability-publication`.
- `selected_workspace_baseline_malformed` / `selected_workspace_baseline_uncovered` /
  `selected_workspace_baseline_digest_mismatch` — the recorded baseline cannot be proven; escalate to the
  platform.
- `selected_workspace_commit_operations_unavailable` / `selected_workspace_head_commit_not_in_ancestry` /
  `selected_workspace_ancestry_too_long` — the commit history cannot be replayed; escalate to the platform.
- `selected_workspace_chain_read_timeout` / `selected_workspace_publication_interrupted` — Cynap could not finish
  publishing this workspace. Wait. Cynap tries again by itself, and the next approved Change also publishes. If the
  same code is still there tomorrow, contact Cynap.
- `selected_workspace_tree_content_missing` — Cynap did not keep the contents of a file that the published
  tree needs, so it published nothing. This is a Cynap fault, not your config. Contact Cynap with the
  workspace name.
- `selected_workspace_tree_too_large` — the workspace's files are over the limit of 1,000 files or 50 MB, at
  the tip or at an earlier commit that the publish replays. Trying again gives the same refusal, and a commit
  that removes files does not shrink the earlier ones. Contact Cynap.
- For both, Cynap reads its `workspace.publication.chain_read` log event: one line per read of the commit
  history, with how many commits and bytes were read and how the read ended. You cannot read it yourself.
- `selected_workspace_app_overlay_unsupported` — the Org holds an App-installed Solution; ordinary publication
  of such Orgs is not built yet.
- `app_action_*`, `business_map_*`, `bootstrap_*` — the activated config itself is refused (an invalid action,
  a missing `context/business-map-capabilities.json` row for a new Solution, an unmanaged file). Commit a fix.
  Exception: `bootstrap_ownership_unresolved` right after the schema step of an App template install is
  expected, and so is the same refusal after each `handler` step. The new entities and automations have
  no owning Solution until the App step lands; Automation Actions stay fenced until then. Continue with
  the next step (`install-an-app-template`); do not commit a fix. A Business Knowledge document that no
  Solution claims is shared Org content and never causes this refusal.

## Quick pre-flight checklist before any authoring task

1. Which of the 3 modes does this task need? → `choose-the-right-mode`.
2. Does the field/table I'm about to touch pass the audience test above —
   would the customer's ops lead query it in their dashboard?
3. Is every config field I'm setting either an accepted **Intent**, or
   genuinely inert (ignored/rejected) if I set it?
4. Am I about to reference a platform type (`CynapContext`, `UserIdentity`)
   with an org-specific field name? If yes, stop — pass it in `input`
   instead.
5. Am I about to hardcode a physical table name? Stop — resolve it through
   the schema registry (`getSchemaRegistry()` / `resolveTableForType()`, see
   `author-a-schema-change`).
6. Does this task make an AI call? Read `configure-customer-ai`, explain its
   billing choices, and keep payer/provider authority out of customer config.

Run trust checks the founder-owned browser grant for legacy and locked Orgs before activation, preview and run. The signed run token restricts browser session and credential routes to the exact custom providers in its pinned session declarations. Built-in sessions arrive through dispatch.
