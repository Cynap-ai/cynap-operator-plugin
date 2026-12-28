---
description: Make an accepted Cynap workspace commit live. It takes one approval on the Changes page, by an Owner, an Admin or a person given Approve changes.
argument-hint: "<commit-sha> [--auto] | --through <commit-sha>"
---

# /cynap-activate

Use this when `workspace_commit` or `workspace_status` returns
`next_action.kind: step_up_and_activate` or `handler_preview_required`, or `owner_approval_required` while
`workspace_status` says `can_approve: true` (the seat of an Admin, or of a person given Approve changes). Run it once with the
digest of the last commit you want live.
`next_action.kind: reconciling` means the platform is finishing a stalled activation: do not
re-activate, discard or re-push that commit. Check `workspace_status` again later.

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-activate.mjs" $ARGUMENTS
```

For a Request-bound Change, run `/cynap-propose` on the full pending lineage first. This command prints the exact Request proposal tip’s Changes link and exits. The Owner grants the Request in Changes; the platform activates its members and delivers the Request.

For an unbound Change, run this when the work is ready; do not ask in chat first. The click on the Changes page is
the approval, so run it and tell the human it is waiting. An Owner, an Admin or a person given Approve changes
can approve, except the changes only an Owner approves. They all run this command the same way. `platform-invariants` has the rule and lists those changes.

**Run it in the background.** It waits with no time limit until the commit is live, which can take hours. Redirect its
output to a file. Read that file for the approval link, and again when the command ends. If the process is killed, nothing is lost: run the same command again
and it picks up. Run on a commit that is already live, it prints `already live` and exits 0.

What it does, for the commit you name and every pending commit before it:

1. Previews every handler commit, oldest first. The first preview that does not pass stops the command before any page
   opens. It prints only the verdict code, fixed operator text, and effect kinds with counts. Never show preview row data.
2. Opens the Changes page once and prints its link. All of those commits are approved there with one click.
   With `CYNAP_OPERATOR_NO_BROWSER=1` in this command's own environment it opens nothing and only prints the link.
3. Prints one line per commit as they go live, oldest first, and exits 0 when the named commit is live.

A first commit that goes live by itself is waited for; the page opens only for the rest. An operator note that stands first
for two minutes without moving ends the command (`note_waiting`).

When somebody else than an Owner runs it and a commit needs an Owner, it opens no page. It names the commit, the reason and the link, and keeps
waiting: send that link to an Owner. When it could not check who may approve, it says so and opens the page, which shows who can.

If fewer commits are approved than you named, the command follows them, then prints the link again for the rest.
It opens no second tab. If a commit needs a new preview during the wait, the command runs it.

If the proxy is away (an update, a restart, a new sign-in) or the platform answers 429, 502, 503 or 504, the command says
so once and keeps waiting. If the operator session ended, finish the sign-in in the browser (`/cynap-status` opens it again) and it carries on.
An approval already given does not depend on the session.

It exits 1, with a reason, when:

- `approver_seat_required`: this seat cannot approve. Send an Owner, an Admin or a person given Approve changes the printed Changes link. After the
  approval, run the command again to follow it.
- `owner_seat_required`: this seat cannot approve, and only an Owner can approve this. Send an Owner the printed Changes
  link, then run the command again to follow it.
- `activation_stopped` or `activation_expired`: the approval ended before the commit went live. The output names where it
  stopped, why, and what is still pending. Whoever may approve it can Retry on the Changes page; then run the command again. An
  approval that had already ended when the command started is printed once and does not end the run. A commit that had
  already started when its approval ended is finished by the platform, so the command keeps waiting for it.
- `commit_not_on_chain`: the commit may have been discarded, or have gone live more than 50 activations ago. Run
  `/cynap-status`.
- A preview could not start, for example `preview_daily_cap` or `preview_queue_full`. The line says when to run again.
- A read failed for another reason. The line gives it. An approval on the Changes page is not affected: run the same
  command again.
- `note_waiting`: the first pending commit is an operator note that waited for a Request's delivery. It goes live with the
  next operator note, or when an Owner approves the later commit on Changes. While that delivery is still under way (up to
  about 70 minutes) another note waits too, so push it after that. The output gives the link. Then run the
  command again.
- `not_activated (<next action>)`: the first pending commit needs something else first.

`the chain is frozen` means a platform admin must release it. Do the read-only diagnosis it names.

`--auto` is for the platform test Org only: the portal accepts the pending commits up to this one as its seeded
Owner persona, or refuses with `automatic_grant_refused` and a reason. The previews and the wait are the same.

`--through <sha>` is the same activation, named for the last of several pending commits. When one approval cannot reach
that commit, the page links to the last commit that can be approved first and says that yours comes after it. Once those
are live, the command prints the link for the rest.

`--json` prints one JSON object per line: `{state, …}` for each event, then the result,
`{ok: true, state: "activated", commit_sha, already_live, ready}` or `{ok: false, code, commit_sha, …}`.

A browser handler (`capabilities: ["browser"]`) activates like any other handler: only through a
passing preview. Run `/cynap-preview <automation-id> <commit-sha>`; activation needs a pass. A pass
with zero captured writes needs no further approval; every captured write is listed on the
Changes page and must be approved there.

A commit that only switches one automation off (`enabled: false`, nothing else changed against live) needs no preview,
only the approval.

`handler_unproven` means this exact handler bundle lacks a passing proof: run
`/cynap-preview <automation-id> <commit-sha>`, then re-read status. A
`preview_unavailable` refusal means preview admission is not open. The commit
can be valid, but the strictly ordered chain cannot advance behind it until
preview is available or an authorized chain remedy is applied. Stop and report
the commit SHA; do not repeatedly activate it. A frozen chain
(`workspace_writes_frozen`) needs a platform admin; the operator has no
unfreeze command.

A refused activation leaves that commit at the head of the pending chain, and every commit pushed
behind it answers `blocked_by_chain`. Pushing a fix on top does not help: discard the refused commit
with `/cynap-discard <commit-sha> --reason <text>`, run `/cynap-pull`, then push the fix as a new
commit. Do not discard a commit that can still pass, such as one waiting on `/cynap-preview`.

`gate_change_not_alone` means an existing check was edited or deleted in the
same commit as a runtime change. Ship the check change separately.
`checks_uncovered_path` means a changed managed path has no exact-path check
assertion in the pending suite; add coverage and make a new commit. For a deleted
path, the covering assertion needs `"allow_absent": true`.

A commit that changes `communication/webchat/<bot-slug>.json` or `communication/email/<bot-slug>.json` also sets up
that website chat or mailbox (see the `install-website-chat` skill). After `live: commit <sha>`, the command prints
every website chat or mailbox that is not on, with the reason and the next step, and `channels` holds the same rows
under `--json`. No such line means all of them are on.

`webchat_provisioning_failed` or `email_provisioning_failed` means nothing went live. `/cynap-status` prints the
reason and the fix under `last failure`; then activate the same commit again, unless it asks for a new one.
`channel_setup_unavailable` means Cynap could not check: try again in a few minutes.
A commit may change only one channel binding file (`binding_change_not_single`), and not beside files whose
activation finishes in the background, such as `solutions.json` or an automation (`binding_change_not_alone` names
them). Activate those first, then the binding on its own.

`record_app_plane_unavailable` means the commit brings an App page whose table could not be prepared, so nothing went
live and the commit is still pending. `/cynap-status` prints the cause under `last failure`. Stop and hand off to
platform on-call with the commit SHA; approving again is safe, but it refuses until they clear the cause.

`context_doc_owner_review_required` means the commit creates, changes, deletes or renames a `context/*.md` document
that Cynap already serves from its own copy, so the edit would not reach every reader. The Owner makes the edit in Business
Knowledge in the portal. If the commit was already accepted, run `/cynap-pull`, discard it (that drops every commit
behind it too), leave the listed files out, and push the rest again.

## `baseline_required`

When `next_action.kind` is `baseline_required`, or an activation is refused with `needs_baseline`, a live
file this commit changes or deletes differs from the recorded live version, or has no record. `paths` names
each one. The refusal covers the whole commit: nothing was written or deleted, so the Request is not delivered.

Stop and hand off to platform on-call with the listed paths. Do not retry and do not overwrite. Cynap commits
the exact live bytes, which records them. For a commit bound to a Request, the way forward is then:

1. The proposal is retracted, or its stopped approval returns the Request to you.
2. The Owner discards the refused commit, and every commit behind it.
3. Cynap commits the exact live bytes of the listed files, and that commit goes live.
4. Run `/cynap-pull`, push your change again on top, propose it, and get a new approval.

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
