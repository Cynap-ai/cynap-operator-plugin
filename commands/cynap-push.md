---
description: Commit the local working directory's changes against the connected org's chain.
argument-hint: "-m <message> [--intent <edit|repair|revert|provision|migration|drift_repair>] [--request <number> | --rebuild <surfaceId>] [--dry-run] [--dir <path>] | --baseline [--dir <path>] [--json]"
---

# /cynap-push

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-push.mjs" $ARGUMENTS
```

A push is a draft: it commits to the org's accepted chain and deploys nothing. Run it without asking
in chat; `/cynap-activate` opens the Changes page, where it is approved with one click. See the lifecycle rule in `platform-invariants`.

Plans creates/updates/deletes against `.cynap/state.json`, then:

1. **Refuses locally** if the plan touches a `generated`/`unknown` path or a
   git-only kind (such as `reclaims.json`) — naming each path's entrance.
   Checks, handler source, and surfaces are operator-routable. Nothing further
   runs on a refused path.
2. **Runs the accepted live `checks/` suite**, if it has one, with the same engine as
   `/cynap-checks`, against the resultant planned content. A check file replaced by this
   push is evaluated from its planned bytes; unchanged check files come from live.
   Refuses on failure. If a content change would break an unchanged live check, ship
   the check update first, then pull and ship the content change. **There is no skip flag** — a commit
   that can't activate blocks the chain for everyone behind it.
3. **Validates** with `workspace_validate` and refuses on findings. Every refusal, dry run or
   real, prints each error (`[code] path:line: message`), the server's message, and the
   `validation run:` id.
4. **Commits** with `workspace_commit` (`expected_head_sha` = the last pull's sha, a required
   `-m`). `parent_mismatch` means the tip moved — run `/cynap-pull` first. `chain_full` names
   the commit to activate or discard (`/cynap-discard`) before pushing again. A byte-identical retry reports as a
   replay, not a new commit.
5. **Updates state** atomically, then prints the chain position.

## Request-bound pushes

<!-- generated:request-bound-push — do not edit; run scripts/build-surface-contract.mjs -->
Pass `--request <number>` to bind a push to a Request in the connected Org, including an App install.
Use 1–15 digits starting with 1–9. Pass the flag once. It cannot combine with `--rebuild` or `--baseline`.
Supply `.cynap/change-overview.json`. The connected Org’s `request_get` resolves the number.
The commit carries that Request id, the overview and the expected parent. The server validates authority and Intended outcomes.
With changes to review, `--dry-run` prints the resolved Request and validation results without committing.
A bound push with an empty plan stops with `no_changes`. A missing Request is `request_not_found`.
An unavailable lookup or invalid response is `request_lookup_failed`. Read the Request before continuing.
<!-- /generated:request-bound-push -->

Follow the `install-an-app-template` skill to submit an App install. After an accepted
Request-bound push, use `/cynap-propose <commit-sha> --request <number>` for Owner review.

## Surfaces (`surfaces/<id>/**`)

A push that touches a surface is built by the platform before it is committed: at most **one**
surface directory per push. A refusal prints the code, the builder's findings (file:line and the
rule that fired) and a one-line fix. Nothing is committed on a refusal.

<!-- generated:surface-refusals — do not edit; run scripts/build-surface-contract.mjs -->
| Code | Meaning | Retryable |
|---|---|---|
| `surface_build_failed` | the surface build failed | no |
| `surface_lint_failed` | the surface source uses a construct surfaces may not use | no |
| `surface_import_rejected` | the surface imports a module, or its CSS references a file, outside the allowed set | no |
| `surface_manifest_invalid` | the surface directory, routes.json or tools.json is invalid | no |
| `surface_tool_not_callable` | the surface calls a tool it may not call | no |
| `surface_csp_not_empty` | a _meta.ui.csp domain list is not empty | no |
| `surface_too_large` | the built surface bundle is over its size cap | no |
| `surface_too_many` | this push touches more than one surface | no |
| `surface_receipt_invalid` | the platform could not verify the build | no |
| `surface_build_busy` | another surface build for this org is running | once |
| `surface_build_timeout` | the surface build did not fit in this request | once |

Retryable: `surface_build_busy`, `surface_build_timeout`. On one of these, retry `/cynap-push` once; if it repeats, stop and report the request id and the findings. Every other code needs a change to the source or the manifests: repeating an identical push is not a fix.
<!-- /generated:surface-refusals -->

<!-- generated:surface-assets — do not edit; run scripts/build-surface-contract.mjs -->
A surface directory holds `routes.json`, `tools.json`, code (`.tsx`, `.ts`, `.css`) and assets (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.woff2`). Every other file is refused. Assets are inlined into the bundle: import them statically, or reference them from CSS with a relative `url(./file)`. The directory holds only the surface's own files (index.tsx, routes.json, tools.json, theme.ts, styles.css, relative modules, image/font assets): automation handlers live under `automations/handlers/<id>/` at the workdir root, never inside `surfaces/<id>/`.
<!-- /generated:surface-assets -->

<!-- generated:surface-imports — do not edit; run scripts/build-surface-contract.mjs -->
A surface may import only `@cynap/surface-sdk`, `react`, `react/jsx-runtime`, `react-dom`, `react-dom/client`, and relative files inside its own directory.
<!-- /generated:surface-imports -->

After a commit that built a surface, `/cynap-push` prints one line per built surface,
`candidate: <portal>/<org>/_surface-candidate/<commit_sha>/<surfaceId>/` (and `candidate_urls`
in `--json`): the Owner or an Admin opens it to see the unapproved view, read tools only. The
builder's warnings (a write through `useTool`, a bundle over 85% of its cap, and on a `--rebuild`
a raw element or colour literal) print under it; they do not block the commit. A push that edits
surface source is refused on a raw `<button>`/`<input>`/`<select>`/`<textarea>`/`<table>`/`<h2>`–`<h6>`
or a colour literal, one `file:line:column: message [rule]` per finding naming the kit component.

**`--rebuild <surfaceId>`** commits no file changes and rebuilds that surface against the current
platform builder — how a new Surface SDK minor reaches an approved surface (there are no silent
platform rebuilds). Design findings in unchanged source are warnings here, never a refusal. The rebuild is a draft like any push; it is approved at activation.

**Runtime changes need `/cynap-activate <commit_sha>` separately.** A commit
containing only commit-only files auto-activates.

`--dry-run` stops after step 3 (validate) — nothing is committed.

## `--baseline` (Owner, first checkpoint only)

A workspace that cannot publish without a baseline is refused `selected_workspace_tree_unprovable`, and no
page update or App action goes out. Do not start a baseline then. Cynap has to approve it for this workspace first. Contact Cynap;
no Owner is asked before that. Everything below applies after that approval.

`/cynap-push --baseline` asks the server to record the Org's current live tree as the first proven
checkpoint of its history (intent `baseline`). It sends only `{ intent: 'baseline', expected_head_sha }`
from `.cynap/state.json`: it does not read the working directory, plans nothing, and refuses every other
flag except `--dir`, `--json` and `--proxy-url`. Only the Org Owner may mint one, once per Org; a second
is refused `baseline_not_needed`.

The server assembles the commit in the background. The command waits a bounded time for the outcome;
past it, it prints `/cynap-status --baseline <request-id>` to read the outcome instead of re-sending. On
acceptance it prints the commit SHA, the file count, the drift against the published head, any action
configs that keep the Org fenced, and the portal Changes page link (an activation-grant URL when the
server sends one). The Owner approves the baseline on the Changes page; `/cynap-activate` cannot.

Two outcomes are not success:

- `baseline_discarded` (state `refused`): the baseline commit was discarded before it was activated, by
  `/cynap-discard` or by a later discard of an earlier commit. Follow the block's `next_action`: it puts
  Cynap's approval first, says "run /cynap-push --baseline again" only when a retry can succeed, and otherwise names what is in the way
  (pending commits, a freeze or claim, an App overlay, or a checkpoint that already exists).
- `unproven`: the server cannot show the baseline commit activated or still pending. The command stops
  and prints `/cynap-status --baseline <request-id>`; do not re-send. Report it to Cynap if it persists.

A baseline is a bootstrap, never a drift repair. When `next_action.kind` is `baseline_required`, the
answer is not `--baseline`: a live file in `paths` differs from the recorded live version, or has none. Stop and
follow [`baseline_required`](cynap-activate.md#baseline_required). Against a server that predates the
intent, the command prints a version-skew message and sends nothing else.

## Usage

```
/cynap-push -m "<message>" [--intent edit] [--request <number> | --rebuild <surfaceId>] [--dry-run] [--dir <path>]
/cynap-push --baseline [--dir <path>] [--json]
```

Requires a prior `/cynap-pull` into the same directory — there is no `.cynap/state.json`
without one.

Pull immediately before editing: an old local base can silently diverge from the
accepted tip. Pull and push may take minutes without interim output. Run a
long command in the background with stdout/stderr redirected to an output
file, then read that file and its exit status when it finishes. Keep the
shell invocation rooted at `${CLAUDE_PLUGIN_ROOT}`, never a copied versioned
plugin-cache path. In a pulled tree, `checks/` holds suites, `operator/skills/`
holds org authoring instructions, `operator/scripts/` holds read-only scripts,
and test files/`__tests__/` run through `/cynap-test`.

An existing check edit or deletion cannot ride with a runtime change
(`gate_change_not_alone`). A new check may accompany a change. A changed
managed path with no assertion naming it is refused up front, during push
validation, with `checks_uncovered_path`, and again at activation; add coverage
in a check before pushing. Deleting a managed path counts as changing it. To retire
a file (for example a handler's `config.json`), keep or add a check assertion naming
it with `"allow_absent": true` — the assertion passes once the file is gone — then
delete the file in a later commit. Delete the check last, if at all.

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
