---
description: Propose an accepted workspace commit on a claimed Cynap Request.
argument-hint: "<commit-sha> --request <number>"
---

# /cynap-propose

Use this when you hold a claimed build Request and your change for it is ready for the Owner.
"Ready" means two things are true:

1. Your Request-bound commit was accepted. Use the 64-character digest it returned.
   For an App install, submit that commit with `/cynap-push --request <number>`.
2. Your local checks pass for that commit (`/cynap-checks`, and `/cynap-preview` for a handler).

A new automation takes two commits, because one commit cannot hold both:

1. The handler with its config and its check.
2. The line in `solutions.json` that adds the automation to a Solution, in a new commit on top.

Run `/cynap-preview <automation> <first-commit>` for the first commit, then propose the second one.
The proposal carries both, and one approval puts them live in order.

Run it once with that commit digest and the Request's number:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-propose.mjs" $ARGUMENTS
```

Propose the exact tip of the Request’s pending Changes. The Owner reviews the Request’s Changes grant and approves its activation there. The platform delivers the Request after the approved tip is selected.

## What it does

1. Reads the Request with `request_get`. If its state is not `claimed`, the command stops here
   and says so. Nothing is sent.
2. Asks the local proxy to prepare a proof. The server rebuilds the exact files of your commit,
   runs the org's checks on them, and returns a receipt bound to this Request, its current
   version and this commit.
3. Calls `request_operator_transition` with `verb: propose`, the commit digest and that receipt.

It prints one line on success. On a refusal it prints what is wrong, the files or the automation it
is about, and the server's next step: who acts, and the command when there is one. It exits non-zero. Add `--json` for the raw result.

Do not call `workspace_prepare_commit_proof` yourself. It is not on your tool list. Preparing a
proof needs a stronger credential than your session holds, so the proxy mints one for this
single call and discards it. It is never shown to you or stored.

## Refusals you can meet

- `request_not_claimed`: the Request is in another state. Claim it first, or read it with
  `request_get` to see who holds it.
- `forbidden_actor`, `tool_not_available` or `proof_credential_refused`: your seat cannot
  prepare a proof. The Owner, or an operator with a grant, has to claim and build this request.
- `proof_credential_failed`: the proxy could not mint the credential. Run `/cynap-status`; if
  your sign-in expired, run `/cynap-connect`, then run this command again.

Every other refusal is the server's, and it prints its own next step. Do that step, then run this
command again. When the step is the Owner's or Cynap's, report the code and the Request number; do
not retry in a loop.
