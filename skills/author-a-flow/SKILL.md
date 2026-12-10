---
name: author-a-flow
description: Author a conversational bot (WhatsApp/Slack/Roam DM) as a Flow-Runner config — the canonical path for all new conversational automations. Use after choose-the-right-mode routes here.
---

# author-a-flow — Flow-Runner Authoring

**Build Facts:** on a claimed Request, call `build_facts_query` only after `request_discover` has recorded Stated intent (with no claimed Request, call it any time), and apply the facts it returns. When a platform mechanic you needed was missing, vote `missing_context` through `build_facts_query` instead of writing a note.

You are authoring a **conversational bot** for one customer org. This is a
platform-runtime config with customer AI consumption on each model round-trip.
If you haven't confirmed this is the right mode, go read
`choose-the-right-mode` first.

Read `platform-invariants` and `configure-customer-ai` before this skill if
you haven't this session. Explain native versus BYOK billing before choosing a
model; the flow config does not choose the payer.

## Deliverable shape

```
communication/flows/{flow-id}/flow.json
communication/flows/{flow-id}/bots.json   (optional — channel binding)
```

You are authoring the config only — never the runner code.

**Bot slug — match the Owner's exactly.** A Roam or Telegram bot routes only when its `bots.json`
entry `{channel, slug}` and the key the Owner connected carry the same slug. The Owner sees it in
the portal under Integrations → Roam Bot (or Telegram Bot) → Manage, in monospace under each bot's
name, and types it in the "Bot slug" field when adding a bot. Either side may come first: a key
connected for a slug `bots.json` does not declare yet is saved with a warning, and the bot starts
answering once you declare that exact slug and activate. Lowercase letters, digits, `-` and `_` only.

## The schema (quote verbatim, do not paraphrase)

`flowConfigSchema`, the shape the platform validates:

```typescript
export const flowConfigSchema = z.object({
  schema_version: z.literal(1),
  id: z.string().regex(FLOW_ID, 'flow_id must match ^[a-z0-9_-]+$ (no path separators or ..)'),
  lane: z.enum(['config', 'code']).default('config'),
  model: modelRef,               // { provider, model, baseURL: url|null }
  instructions: z.string().min(1),
  capabilities: z.array(z.string()).default([]),
  tools: z.array(z.string()).max(64).default([]),
  allowed_automations: z.array(z.string().min(1)).max(16).optional(),
  dispatch: z.enum(['sync', 'async']).default('sync'),
  async_ack_text: z.string().min(1).max(2000).optional(),
  context_preload: z.array(ContextPathSchema).max(8).default([]),
  context_allowlist: z.array(ContextPathSchema).max(8).default([]),
  subagents: z.array(subagent).max(16).default([]),
  subject_scope: z.object({ kind: z.string().min(1) }).strict().optional(),
  memory: z.object({
    provider: z.string().default('default'),
    scopes: z.array(z.string()).default(['user', 'org']),
  }).strict().default({ provider: 'default', scopes: ['user', 'org'] }),
  budget: z.object({ max_usd, max_rounds, rate_per_min }).strict(),
  escalation: z.object({ enabled: z.boolean().default(false), max_usd }).strict().default(...),
}).strict();
```

`.strict()` means **no extra fields** — a typo'd field name is a hard
schema-parse rejection, not a silently-ignored key.

## Gotchas (load-time rules)

1. **`allowed_automations[]` is REQUIRED if `tools` includes
   `automation_run_sync` or `trigger_automation`**. Absent or empty pin lets
   ANY org automation run — this is a hard load-time rejection, not a warning:

   > "flow '{id}' declares automation-invoking tool(s) […] but does not pin
   > `allowed_automations[]`. An empty pin permits running ANY automation in
   > the org — declare the exact automation_id(s) this flow may run."

2. **`dispatch:"async"` REQUIRES a non-empty `async_ack_text`**. Async
   correctness must not depend on
   the LLM acking in prose — the platform sends `async_ack_text`
   deterministically via the channel adapter at dispatch time. Omitting it
   with `dispatch:"async"` is a load-time config error:

   > "flow '{id}' sets dispatch:'async' but declares no async_ack_text.
   > Async dispatch acks deterministically via the channel adapter (not LLM
   > prose) — declare async_ack_text."

3. **`model.baseURL` is SSRF-guarded** by the platform: must parse as a valid URL,
   protocol must be strictly `https:`, hostname must not be
   `metadata.google.internal` or any private/link-local/CGNAT/IPv6-ULA
   range, and the hostname must appear in the
   platform-managed `allowedHosts` list. A `baseURL` pointing at
   `169.254.169.254` or an unlisted host is rejected at load time — this
   applies to `model.baseURL` AND every `subagents[*].model.baseURL`.
   A native route serves only a model the platform lists as native-capable: a
   native provider model with `baseURL: null`, or an `openrouter` model with
   `baseURL` exactly `https://openrouter.ai/api/v1` (a flow without it fails
   closed). Any other endpoint or an unlisted model is refused at activation
   with `model_capacity_unavailable`, and the refusal names the admitted list.
   A custom approved endpoint is a legacy BYOK transport only.

4. **A declared tool must be permitted, not just approved** — the platform
   computes `declared ∩ grant`, and a tool you declare that IS in the approved
   grant but has no platform permission entry gets a **loud rejection**
   naming the dropped tool, not a silent drop.
   If you hit this, the fix is a platform-side permission entry — flag it
   as platform work, don't remove the tool to work around it unless the
   tool genuinely isn't needed.

5. **`escalation.enabled: true` is rejected** — escalation is phased and not
   yet implemented. Leave it `false`.

6. **Guard and author-learning text that matches the instruction screen is
   rejected with `INSTRUCTION_TEXT_REJECTED`**. The error
   names the matched pattern, never the text. Rephrase the rule so it does not
   read as a prompt-override ("ignore previous instructions", role tags, and
   similar). Context-preload docs and skills are never rejected: they are
   escaped, and a screen hit there only shows up as `boundary_screen_hits` on
   the run, a signal to fix the doc.

7. **Budget fields are clamped, not rejected** — `max_usd`/`max_rounds`/
   `rate_per_min` are each capped (`Math.min()`) against a platform ceiling.
   Setting a high budget is a request, not a decision — the platform owns
   the ceiling, and the
   effective value silently narrows. Don't assume your declared budget is
   what actually applies — it's an upper request, not a guarantee.

8. **A bot with no member path must keep its entry flow inside the public
   ceiling, or the push is refused** (`public_reach_exceeds_ceiling`). A bot has
   no member path when it is a webchat or email bot (anonymous: a binding never
   lifts those senders), or when it is `audience: "external"` with
   `accept_unpaired: true` and `communication/sender-bindings.json` binds no
   sender on its channel. A pairing does not count: it is not workspace content.
   The public ceiling is `events_emit` and `conversation_request_handoff` as the
   only tools, no `subagents`, no `fallback_dispatch`, and Context only under
   `public/<flow-id>/`. The check runs on every `bots.json`, `flow.json` and
   `sender-bindings.json` push, so widening the flow later, or removing a bot's
   last binding, is refused too. A bot with bound senders may declare member
   items: bound senders get them, and any sender who is not a member still runs
   as `public` with the ceiling applied at run time.

## A minimal correct example

`communication/flows/example-flow/flow.json`:

```json
{
  "schema_version": 1,
  "id": "example-flow",
  "lane": "config",
  "model": {
    "provider": "openrouter",
    "model": "openai/gpt-5.4",
    "baseURL": "https://openrouter.ai/api/v1"
  },
  "instructions": "You are the example-org async-delivery agent. For ANY user message, immediately call the automation_run_sync tool exactly once with automation_id 'example-automation'. Do NOT write a prose reply yourself — the platform sends a deterministic acknowledgement, and the real reply is delivered when the dispatched handler run terminalizes. Call the tool once and stop.",
  "capabilities": [],
  "tools": ["automation_run_sync"],
  "allowed_automations": ["example-automation"],
  "context_preload": [],
  "context_allowlist": [],
  "subagents": [],
  "dispatch": "async",
  "async_ack_text": "Got it — processing now, I'll reply when it's done. (example-org async example)",
  "memory": { "provider": "default", "scopes": ["user", "org"] },
  "budget": { "max_usd": 0.05, "max_rounds": 2, "rate_per_min": 6 },
  "escalation": { "enabled": false, "max_usd": 0.5 }
}
```

Note how gotchas 1 and 2 are both satisfied together: `tools` includes
`automation_run_sync` → `allowed_automations` is non-empty; `dispatch` is
`async` → `async_ack_text` is set.

A simpler sync, no-automation-tool example is
`communication/flows/default/flow.json` — no
`allowed_automations` needed because `tools` contains no automation-invoking
tool, and `dispatch` defaults to `sync` so `async_ack_text` is unnecessary.

## Authoring checklist

1. Confirm this is genuinely conversational (real-time reply to a human) —
   otherwise go back to `choose-the-right-mode`.
2. Write `instructions` as a directive system prompt, not a vague
   description — the model reads this literally.
3. Declare only the `tools[]` this bot actually needs (least privilege).
4. If any tool is automation-invoking (`automation_run_sync`,
   `trigger_automation`), pin `allowed_automations[]` to the exact
   automation id(s).
5. Decide `dispatch: sync` (default, relayed inline) vs `async` (true async
   Event invoke) — if async, write `async_ack_text`.
6. Set a realistic `budget` — remember it's clamped to a platform ceiling
   regardless of what you write.
7. If this bot needs row-level data isolation ("user only sees their own
   rows"), that requires the `subject_scope` field resolved from a
   platform-verified identity source — never rely on prompt
   discipline alone to promise row isolation.

---

## Declare a freshness expectation

A scheduled automation that can write should declare how much it must get done, so a schedule that
runs green while applying nothing is caught. Add a block to the config, with a window you actually
mean (a window shorter than the schedule interval draws a warning):

```json
"freshness": { "min_effects": 1, "window": "36h" }
```

`min_effects` is 1–10,000 and `window` is `<n>h` or `<n>d` (1 hour to 90 days). `kinds` is optional:
a non-empty set drawn from `write`, `message`, `automation_trigger`, `artifact_write` and
`outbound_request`; omitted, it counts every kind except `artifact_write`. Freshness measures
activity, not truth: a no-op write still counts. To catch "the data went stale", author an
Operations Condition (`operations/conditions/*.yaml` with `analytics_read` and `stale_after_seconds`)
as well. A plan-only automation that never applies effects declares no `freshness`.
