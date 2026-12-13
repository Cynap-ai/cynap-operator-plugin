---
description: Install a Cynap App template into an org, as the fulfilment of a claimed build Request.
argument-hint: "list | apply <appId> --expect <template-id> --org <slug> [--dry-run] [--dir <workdir>] [--resume-receipt <file>] [--plan-output <file>]"
---

# /install-an-app-template

The procedure lives in the `install-an-app-template` skill. Read it before you run anything. Use the Operator seat and run the same-Org readiness guard before each dry run, apply and push.

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-app-template.mjs" $ARGUMENTS
```
