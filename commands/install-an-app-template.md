---
description: Install a Cynap App template into an org, or remove (uninstall) an installed one, as the fulfilment of a claimed build Request.
argument-hint: "list | apply <appId> --expect <template-id> --org <slug> [--dry-run] [--dir <workdir>] [--resume-receipt <file> | --resume-schema <schema-commit-sha>] [--plan-output <file>] | remove <appId> --expect <template-id> --org <slug> [--installed-commit <file>] [--dry-run] [--dir <workdir>]"
---

# /install-an-app-template

The procedure lives in the `install-an-app-template` skill. Read it before you run anything. Use the Operator seat. For an install, run the same-Org readiness guard before each dry run, apply and push. For a removal, confirm your claim with `request_get` before each push instead, as the skill's "Remove an installed App" section says.

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin/cynap-app-template.mjs" $ARGUMENTS
```
