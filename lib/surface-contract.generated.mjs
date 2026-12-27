// GENERATED — DO NOT EDIT. Rebuild with the plugin package's build-surface-contract script.
// The surface build contract: the closed import set, the surface refusal codes (meaning, hint,
// retryability), the workspace and activation refusal docs (with actor) and the build finding rules.

export const SURFACE_IMPORT_CLOSED_SET = Object.freeze([
  "@cynap/surface-sdk",
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client"
]);

export const SURFACE_REFUSAL_DOCS = Object.freeze({
  "surface_build_failed": {
    "meaning": "the surface build failed",
    "hint": "Read the findings: an esbuild finding is your source; otherwise the builder was unavailable, so re-run /cynap-push once and report the request id if it repeats.",
    "retryable": false
  },
  "surface_lint_failed": {
    "meaning": "the surface source uses a construct surfaces may not use",
    "hint": "Talk to the host only through @cynap/surface-sdk hooks (no postMessage, parent/top/opener, eval or ext-apps), and draw with kit components: no raw button/input/select/textarea/table/h2–h6 and no colour literals.",
    "retryable": false
  },
  "surface_import_rejected": {
    "meaning": "the surface imports a module, or its CSS references a file, outside the allowed set",
    "hint": "Import only @cynap/surface-sdk, react, react-dom, or relative files inside the surface; in CSS, reference a file inside the surface with a relative url(./file).",
    "retryable": false
  },
  "surface_manifest_invalid": {
    "meaning": "the surface directory, routes.json or tools.json is invalid",
    "hint": "Keep index.tsx, routes.json and tools.json in the surface directory, and match both manifests to their schemas (unknown keys are refused).",
    "retryable": false
  },
  "surface_tool_not_callable": {
    "meaning": "the surface calls a tool it may not call",
    "hint": "Declare every tool the surface calls in tools.json, only app-visible tools, and use useQuery for reads and useMutation for mediated writes.",
    "retryable": false
  },
  "surface_csp_not_empty": {
    "meaning": "a _meta.ui.csp domain list is not empty",
    "hint": "Leave every _meta.ui.csp domain list empty; fetch data through SDK tools instead.",
    "retryable": false
  },
  "surface_too_large": {
    "meaning": "the built surface bundle is over its size cap",
    "hint": "Shrink the bundle: drop large inlined assets or unused imports.",
    "retryable": false
  },
  "surface_too_many": {
    "meaning": "this push touches more than one surface",
    "hint": "Push one surface per commit: split the change so it touches a single surfaces/<id>/ directory.",
    "retryable": false
  },
  "surface_receipt_invalid": {
    "meaning": "the platform could not verify the build",
    "hint": "The platform could not verify this build. Nothing was stored; report the request id to Cynap.",
    "retryable": false
  },
  "surface_build_busy": {
    "meaning": "another surface build for this org is running",
    "hint": "Another build for this org is running. Re-run /cynap-push in a few seconds.",
    "retryable": true
  },
  "surface_build_timeout": {
    "meaning": "the surface build did not fit in this request",
    "hint": "The build did not fit in this request. Re-run /cynap-push once; if it repeats, shrink the surface.",
    "retryable": true
  }
});

export const WORKSPACE_REFUSAL_DOCS = Object.freeze({
  "request_changed": {
    "meaning": "the Request changed after it was read",
    "hint": "Read the current Request and confirm the install intent again.",
    "retryable": false,
    "actor": "operator"
  },
  "claim_not_held": {
    "meaning": "this login does not hold the live claim on the Request",
    "hint": "Never release the claim because of this refusal. A dispatched agent stops here and waits for an explicit redispatch. A person reconnects with /cynap-connect, reads the current Request, and retries with the same claim; if the claim has lapsed, claim the Request again at its current version.",
    "retryable": false,
    "actor": "operator"
  },
  "prerequisite_not_adoptable": {
    "meaning": "a declared prerequisite commit is not an activated commit of this claim",
    "hint": "Stop and keep the claim. Send the Owner the exact prerequisite commit SHA and ask how to continue.",
    "retryable": false,
    "actor": "owner"
  },
  "workspace_status_unavailable": {
    "meaning": "the workspace status could not be verified",
    "hint": "Read workspace status again. Report repeated failures to Cynap.",
    "retryable": true,
    "actor": "platform"
  },
  "input_invalid": {
    "meaning": "the install input failed validation",
    "hint": "Correct the input and retry with the exact Request and workspace coordinates.",
    "retryable": false,
    "actor": "operator"
  },
  "bootstrap_ownership_unresolved": {
    "meaning": "a file or record the App adds or changes does not resolve to exactly one owning Solution",
    "hint": "Read the refusal path. The App's own files must be owned by the App's Solution; nothing was committed.",
    "retryable": false,
    "actor": "operator"
  },
  "bootstrap_capability_solutions_mismatch": {
    "meaning": "the Business Map capabilities name a Solution the workspace does not declare",
    "hint": "Read the refusal and align the capability rows with solutions.json; nothing was committed.",
    "retryable": false,
    "actor": "operator"
  },
  "install_path_unsupported": {
    "meaning": "the install changes a file kind an App install cannot publish yet",
    "hint": "Report the refusal path to Cynap; nothing was committed.",
    "retryable": false,
    "actor": "platform"
  },
  "selected_workspace_tree_unprovable": {
    "meaning": "the workspace tree's ancestry could not be proven",
    "hint": "Report the refusal to Cynap; nothing was committed.",
    "retryable": false,
    "actor": "platform"
  },
  "publication_unavailable": {
    "meaning": "selected publication evidence could not be read",
    "hint": "Read the selected publication again. Report repeated failures to Cynap.",
    "retryable": true,
    "actor": "platform"
  },
  "publication_unsettled": {
    "meaning": "selected publication has not settled at the workspace tip",
    "hint": "Wait for publication to settle, then read workspace status again.",
    "retryable": true,
    "actor": "platform"
  },
  "base_moved": {
    "meaning": "the workspace base changed",
    "hint": "Pull the current workspace and prepare again against its current base.",
    "retryable": false,
    "actor": "operator"
  },
  "workspace_chain_busy": {
    "meaning": "the accepted chain has pending work, an active head or a freeze",
    "hint": "Read workspace status and resolve the active chain work before preparing again.",
    "retryable": true,
    "actor": "operator"
  },
  "app_overlay_present": {
    "meaning": "an active App overlay is present",
    "hint": "Ask Cynap to review eligibility for an overlay-aware release.",
    "retryable": false,
    "actor": "platform"
  },
  "no_content_manifest": {
    "meaning": "the workspace has no verified content manifest",
    "hint": "Ask Cynap to verify the workspace publication baseline.",
    "retryable": false,
    "actor": "platform"
  },
  "install_contract_unavailable": {
    "meaning": "the host or client does not support the install contract",
    "hint": "Update the operator plugin and check the serving release with Cynap.",
    "retryable": false,
    "actor": "platform"
  },
  "install_db_inverse_unqualified": {
    "meaning": "the materializer reaches an effect without a qualified inverse",
    "hint": "Revise the plan to use qualified effects, or ask Cynap to qualify the inverse.",
    "retryable": false,
    "actor": "operator"
  },
  "receipt_missing": {
    "meaning": "the approved Request and commit have no materialization receipt",
    "hint": "Read the activation and publication status before retrying delivery.",
    "retryable": true,
    "actor": "operator"
  },
  "receipt_incomplete": {
    "meaning": "the materialization receipt lacks required evidence",
    "hint": "Ask Cynap to inspect the durable settlement evidence for the Request.",
    "retryable": false,
    "actor": "platform"
  },
  "receipt_stale": {
    "meaning": "the materialization receipt does not match the requested coordinates",
    "hint": "Read the approved Request and exact commit again before proceeding.",
    "retryable": false,
    "actor": "operator"
  },
  "receipt_ambiguous": {
    "meaning": "more than one materialization receipt matches the Request evidence",
    "hint": "Ask Cynap to reconcile the competing receipts before proceeding.",
    "retryable": false,
    "actor": "platform"
  },
  "install_checkpoint_missing": {
    "meaning": "the install has no checkpoint evidence",
    "hint": "Prepare and verify a checkpoint for the exact reviewed plan.",
    "retryable": false,
    "actor": "operator"
  },
  "install_checkpoint_unverified": {
    "meaning": "the checkpoint signature or recovery evidence could not be verified",
    "hint": "Ask Cynap to verify the checkpoint evidence and signing configuration.",
    "retryable": false,
    "actor": "platform"
  },
  "install_checkpoint_expired": {
    "meaning": "the checkpoint recovery window has expired",
    "hint": "Prepare a fresh checkpoint and obtain a new review.",
    "retryable": false,
    "actor": "operator"
  },
  "install_checkpoint_wrong_coordinate": {
    "meaning": "the checkpoint belongs to different install coordinates",
    "hint": "Prepare a checkpoint for the current Request, release and exact plan.",
    "retryable": false,
    "actor": "operator"
  },
  "app_removal_unsupported": {
    "meaning": "the commit removes an App that Cynap cannot take out of service yet; nothing was committed",
    "hint": "Put the Solution's entry back in solutions.json and push again. An App that has, or once had, app actions, or one installed with a signed package, cannot be removed yet.",
    "retryable": false,
    "actor": "operator"
  },
  "solutions_list_unpublishable": {
    "meaning": "the commit leaves a list of Solutions that cannot be published: solutions.json is gone, or it is empty while context/business-map-capabilities.json is still there; nothing was committed",
    "hint": "Keep solutions.json, with [] when no Solution is left. When it is empty, delete context/business-map-capabilities.json in the same commit. Then push again.",
    "retryable": false,
    "actor": "operator"
  },
  "restored_solution_action_unsupported": {
    "meaning": "the commit gives app actions to a Solution that was removed before and is installed again; nothing was committed",
    "hint": "Take the app actions out of that Solution's automations and push again.",
    "retryable": false,
    "actor": "operator"
  },
  "workspace_publication_restore_refused": {
    "meaning": "the commit brings back a removed Solution whose record cannot be restored; nothing was committed",
    "hint": "Take the Solution's entry out of solutions.json, push again, and report the Solution to Cynap.",
    "retryable": false,
    "actor": "operator"
  },
  "REQUEST_AUTHORITY_UNAVAILABLE": {
    "meaning": "this login may not commit under the Request it named; nothing was committed",
    "hint": "Never release the claim because of this refusal. A dispatched agent stops here and waits for an explicit redispatch. A person reconnects with /cynap-connect, reads the current Request, and retries with the same claim; if the claim has lapsed, claim the Request again at its current version. request_id names the claimed Request; it is not an idempotency key, so omit it only for a commit that belongs to no Request.",
    "retryable": false,
    "actor": "operator"
  },
  "build_gate_unavailable": {
    "meaning": "the platform could not build the handler",
    "hint": "Retry the operation; report the request id to Cynap if it repeats.",
    "retryable": true,
    "actor": "platform"
  },
  "build_gate_fault": {
    "meaning": "the platform builder returned an unusable artifact or refused its tenant",
    "hint": "Report the request id to Cynap.",
    "retryable": false,
    "actor": "platform"
  },
  "validation_failed": {
    "meaning": "the changeset failed validation",
    "hint": "Fix the files named in the validation errors, then push again.",
    "retryable": false,
    "actor": "operator"
  },
  "price_catalog_changed": {
    "meaning": "model prices changed between validation and commit",
    "hint": "Run workspace_validate again, then commit with its price_catalog_revision as expected_price_catalog_revision.",
    "retryable": false,
    "actor": "operator"
  },
  "path_class_forbidden": {
    "meaning": "a path in the changeset belongs to a class this seat may not write",
    "hint": "Remove the listed paths from the commit. Owner-class files change through the Owner, not an operator seat.",
    "retryable": false,
    "actor": "operator"
  },
  "owner_field_from_operator_seat": {
    "meaning": "the commit edits an Owner-class field file",
    "hint": "Revert that file in the commit. The Owner changes it.",
    "retryable": false,
    "actor": "operator"
  },
  "kind_not_activatable": {
    "meaning": "the commit holds a file kind that rides its own entrance, not the workspace commit",
    "hint": "Remove the listed paths from the commit and use the entrance named for their kind.",
    "retryable": false,
    "actor": "operator"
  },
  "parent_mismatch": {
    "meaning": "the commit was built on a head that has since moved",
    "hint": "Run /cynap-pull, then re-run /cynap-push.",
    "retryable": false,
    "actor": "operator"
  },
  "chain_full": {
    "meaning": "too many unactivated commits are already waiting in the chain",
    "hint": "Activate or discard the waiting commits, then push again.",
    "retryable": false,
    "actor": "operator"
  },
  "app_held": {
    "meaning": "this App is released only to Orgs of another audience; nothing was committed",
    "hint": "Install this App only into an Org of the audience it is released to.",
    "retryable": false,
    "actor": "platform"
  },
  "workspace_writes_frozen": {
    "meaning": "workspace writes are frozen for this org",
    "hint": "Nothing is wrong with your commit. Wait for the freeze to lift, then retry.",
    "retryable": true,
    "actor": "platform"
  },
  "signer_unavailable": {
    "meaning": "the platform could not sign the commit",
    "hint": "Re-run once; if it repeats, report the request id to Cynap.",
    "retryable": true,
    "actor": "platform"
  },
  "storage_unavailable": {
    "meaning": "the platform could not reach workspace storage",
    "hint": "Re-run once; if it repeats, report the request id to Cynap.",
    "retryable": true,
    "actor": "platform"
  },
  "storage_conflict": {
    "meaning": "a concurrent write won the storage race",
    "hint": "Re-run the command once.",
    "retryable": true,
    "actor": "platform"
  },
  "post_commit_quarantined": {
    "meaning": "the commit was stored, then quarantined by a post-commit check",
    "hint": "Do not retry. Report the request id to Cynap.",
    "retryable": false,
    "actor": "platform"
  },
  "commit_spans_irreversible_effects": {
    "meaning": "a handler change does not pair one source with its matching config",
    "hint": "Commit a handler source with its config in the commit or base tree; delete a source only when it has no config, or delete a flat source with its config when its nested handlers/<id>/ twin stays.",
    "retryable": false,
    "actor": "operator"
  },
  "gate_change_not_alone": {
    "meaning": "a change to an existing checks suite was committed together with other files",
    "hint": "Commit the checks-suite change alone, then push the other files separately.",
    "retryable": false,
    "actor": "operator"
  },
  "path_kind_forbidden": {
    "meaning": "a changed path is outside the kinds this commit entrance may write",
    "hint": "Commit only the channel binding file from its card; any other change goes through the Operator.",
    "retryable": false,
    "actor": "owner"
  },
  "chain_not_clear": {
    "meaning": "the workspace already has a pending change, so a channel binding cannot be committed on top of it",
    "hint": "Approve or discard the pending change first, then try again.",
    "retryable": false,
    "actor": "owner"
  },
  "binding_change_not_single": {
    "meaning": "one commit changes more than one channel binding file",
    "hint": "Commit each communication/webchat or communication/email binding file on its own.",
    "retryable": false,
    "actor": "operator"
  },
  "binding_change_not_alone": {
    "meaning": "one commit changes a channel binding file together with a change that finishes in the background",
    "hint": "Activate the listed files first, then commit the binding on its own.",
    "retryable": false,
    "actor": "operator"
  },
  "context_doc_owner_review_required": {
    "meaning": "the commit changes a Business Knowledge document that Cynap already serves from its own copy; nothing went live",
    "hint": "Make the edit in Business Knowledge in the portal, and leave the listed files out of the commit.",
    "retryable": false,
    "actor": "owner"
  },
  "webchat_provisioning_failed": {
    "meaning": "the website chat this commit binds cannot be set up; nothing went live",
    "hint": "Do what the message says, then activate the same commit again unless it asks for a new one.",
    "retryable": false,
    "actor": "operator"
  },
  "email_provisioning_failed": {
    "meaning": "the mailbox this commit binds cannot be set up; nothing went live",
    "hint": "Do what the message says, then activate the same commit again unless it asks for a new one.",
    "retryable": false,
    "actor": "operator"
  },
  "channel_setup_unavailable": {
    "meaning": "Cynap could not check whether the website chat or mailbox can be set up; nothing went live",
    "hint": "Do what the message says; if it repeats, report the request id to Cynap.",
    "retryable": true,
    "actor": "platform"
  },
  "path_named_twice": {
    "meaning": "one file is named by more than one operation of the changeset",
    "hint": "Join the edits of each listed file into one operation, then push again.",
    "retryable": false,
    "actor": "operator"
  },
  "commit_deadline_passed": {
    "meaning": "the request ran out of time before the commit was written; nothing was committed",
    "hint": "Re-run the same push; if it repeats, report the request id to Cynap.",
    "retryable": true,
    "actor": "platform"
  },
  "checks_uncovered_path": {
    "meaning": "a changed path is not covered by any checks suite",
    "hint": "Add or extend a checks suite so it covers the listed paths, in its own commit.",
    "retryable": false,
    "actor": "operator"
  },
  "checks_tree_indeterminate": {
    "meaning": "the tree could not be read well enough to decide check coverage",
    "hint": "Run /cynap-pull and push again; if it repeats, report the request id to Cynap.",
    "retryable": false,
    "actor": "operator"
  },
  "schema_change_not_admitted": {
    "meaning": "the schema change is not one this entrance admits",
    "hint": "Read schema_deltas and route: correct an invalid declaration in the operator workspace, or escalate an unsupported migration for platform review.",
    "retryable": false,
    "actor": "operator"
  },
  "schema_no_op": {
    "meaning": "the schema change changes nothing",
    "hint": "Drop the schema file from the commit, or make the change you meant.",
    "retryable": false,
    "actor": "operator"
  },
  "preview_input_missing": {
    "meaning": "a webhook-triggered handler was pushed without its synthetic preview input",
    "hint": "Add the handler preview input file next to its config, then push again.",
    "retryable": false,
    "actor": "operator"
  },
  "activation_paused": {
    "meaning": "activations are paused platform-wide",
    "hint": "Nothing is wrong with your commit. Check /cynap-status and retry once the pause lifts.",
    "retryable": true,
    "actor": "platform"
  },
  "activation_in_progress": {
    "meaning": "another schema effect holds this org's lease",
    "hint": "Wait for the running activation to finish, then retry.",
    "retryable": true,
    "actor": "platform"
  },
  "activation_incomplete": {
    "meaning": "an earlier activation did not finish",
    "hint": "Resume the earlier activation with /cynap-activate before activating anything newer.",
    "retryable": false,
    "actor": "operator"
  },
  "executor_fenced": {
    "meaning": "a newer activation executor took over this run",
    "hint": "Check /cynap-status, then retry once if the commit is not live.",
    "retryable": true,
    "actor": "platform"
  },
  "schema_not_ready": {
    "meaning": "the schema effect is not ready to be published",
    "hint": "Check /cynap-status and retry; if it repeats, report the request id to Cynap.",
    "retryable": true,
    "actor": "platform"
  },
  "schema_state_diverged": {
    "meaning": "the live schema and the database disagree",
    "hint": "Nothing in your commit can fix this. Cynap has to bring them back in line; hand off to platform on-call.",
    "retryable": false,
    "actor": "platform"
  },
  "schema_plan_changed": {
    "meaning": "the schema plan changed since it was approved",
    "hint": "Review the current plan on the Changes page, then approve it again.",
    "retryable": false,
    "actor": "approver"
  },
  "schema_live_column_conflict": {
    "meaning": "a declared column already exists live in a shape that cannot be adopted",
    "hint": "Rename the declared column or match the live shape, then commit again.",
    "retryable": false,
    "actor": "operator"
  },
  "schema_apply_failed": {
    "meaning": "the schema change or its data provisioning failed to apply",
    "hint": "Check /cynap-status for the failure, fix the schema change, and commit again.",
    "retryable": false,
    "actor": "operator"
  },
  "schema_already_live": {
    "meaning": "the live schema already has this change, so there is nothing to activate",
    "hint": "Discard the commit.",
    "retryable": false,
    "actor": "operator"
  },
  "schema_apply_budget_exceeded": {
    "meaning": "the schema change is larger than one activation may apply",
    "hint": "Split the schema change into smaller commits.",
    "retryable": false,
    "actor": "operator"
  },
  "handler_unproven": {
    "meaning": "no passing preview stands for the handler, or the approval carries no preview binding",
    "hint": "Run the preview for this automation at this commit, then repeat this step.",
    "retryable": false,
    "actor": "operator"
  },
  "preview_binding_mismatch": {
    "meaning": "the passing preview is not the one that was approved",
    "hint": "Approve this commit again on the Changes page so the approval binds the current pass, then activate.",
    "retryable": false,
    "actor": "approver"
  },
  "preview_ack_required": {
    "meaning": "the preview needs per-effect acknowledgement from the person who approves it",
    "hint": "Review and acknowledge every required effect on the Changes page before approving.",
    "retryable": false,
    "actor": "approver"
  },
  "preview_ack_limit_exceeded": {
    "meaning": "the preview exceeds the approval limit of 10,000 effects",
    "hint": "Reduce the candidate effects and run a new preview.",
    "retryable": false,
    "actor": "operator"
  },
  "handler_base_moved": {
    "meaning": "the handler's base changed since it was approved",
    "hint": "Run /cynap-pull, preview the handler again, and ask an Owner or an Admin to approve the new commit.",
    "retryable": false,
    "actor": "operator"
  },
  "bundle_hash_mismatch": {
    "meaning": "the built handler bundle is not the one that was approved",
    "hint": "Push the handler again and ask an Owner or an Admin to approve the new commit.",
    "retryable": false,
    "actor": "operator"
  },
  "feature_not_granted": {
    "meaning": "the commit wires a platform feature this org has not been granted",
    "hint": "Ask Cynap to grant the platform feature or remove its wiring. Customer Solutions need no grant.",
    "retryable": false,
    "actor": "platform"
  },
  "code_execution_unavailable": {
    "meaning": "code execution is not available to this org right now",
    "hint": "Retry later; if it repeats, report the request id to Cynap.",
    "retryable": true,
    "actor": "platform"
  },
  "approval_mismatch": {
    "meaning": "the approval does not match the config being deployed",
    "hint": "Approve the current commit again on the Changes page.",
    "retryable": false,
    "actor": "approver"
  },
  "host_not_connected": {
    "meaning": "a host the handler declares has no connected integration",
    "hint": "The Owner connects that integration in Integrations, then activate again.",
    "retryable": false,
    "actor": "owner"
  },
  "host_shape_invalid": {
    "meaning": "a declared host is not a valid host entry",
    "hint": "Fix the host entry named in the detail then push again.",
    "retryable": false,
    "actor": "operator"
  },
  "capability_not_granted": {
    "meaning": "a capability the handler needs is not granted to this org",
    "hint": "Request the founder grant for this Org and preserve the approved browser intent.",
    "retryable": false,
    "actor": "platform"
  },
  "private_result_requires_locked_org": {
    "meaning": "this action returns a private answer, which needs the locked network",
    "hint": "Cynap moves workspaces to the locked network. Ask Cynap; do not retry.",
    "retryable": false,
    "actor": "platform"
  },
  "provider_bound_invalid": {
    "meaning": "the run token has no valid signed provider authority for this route",
    "hint": "Ask Cynap to inspect the run token mint and route decision.",
    "retryable": false,
    "actor": "platform"
  },
  "provider_not_declared": {
    "meaning": "the exact provider is outside the run token authority",
    "hint": "Compare the pinned session declaration with the effective bound and the provider requested by the run.",
    "retryable": false,
    "actor": "operator"
  },
  "activation_grant_admission_refused": {
    "meaning": "the approved grant no longer admits this step (its state, seat, generation or Org fence moved)",
    "hint": "Open the Changes page and approve the pending Changes again.",
    "retryable": false,
    "actor": "approver"
  },
  "activation_claim_unavailable": {
    "meaning": "the platform could not claim this Org's activation generation",
    "hint": "Retry the activation; report the request id to Cynap if it repeats.",
    "retryable": true,
    "actor": "platform"
  },
  "activation_internal_error": {
    "meaning": "the activation stopped on an unexpected platform error and released its hold",
    "hint": "Check /cynap-status, then retry once; report the request id to Cynap if it repeats.",
    "retryable": true,
    "actor": "platform"
  },
  "run_trust_unreadable": {
    "meaning": "the run-trust decision could not be read",
    "hint": "Retry once; if it repeats, report the request id to Cynap.",
    "retryable": true,
    "actor": "platform"
  },
  "handler_effect_absent": {
    "meaning": "the reconciler released an activation whose handler effect never landed",
    "hint": "Push the handler again; report the request id to Cynap if it repeats.",
    "retryable": false,
    "actor": "platform"
  },
  "baseline_owner_only": {
    "meaning": "only the Org Owner operator seat can mint a baseline",
    "hint": "This workspace needs a baseline before it can publish. Do not start one and do not ask the Owner for one. Cynap has to approve it for this workspace first. Contact Cynap. After that approval, the Org Owner runs /cynap-push --baseline from their own operator seat.",
    "retryable": false,
    "actor": "owner"
  },
  "baseline_takes_no_operations": {
    "meaning": "a baseline request carried changes, an overview, a Request binding or a rebuild",
    "hint": "Send only intent and expected_head_sha; the server chooses every path and byte.",
    "retryable": false,
    "actor": "operator"
  },
  "baseline_unsupported_org": {
    "meaning": "the Org has no workspace head or chain, or uses an App overlay",
    "hint": "A baseline needs a workspace head and a chain; an App-overlay Org cannot take one.",
    "retryable": false,
    "actor": "platform"
  },
  "baseline_requires_settled_chain": {
    "meaning": "the chain has pending commits, is frozen, or is claimed",
    "hint": "This workspace needs a baseline before it can publish. Do not start one and do not ask the Owner for one. Cynap has to approve it for this workspace first. Contact Cynap. After that approval, activate or discard every pending commit and let the activation finish, then mint the baseline.",
    "retryable": true,
    "actor": "operator"
  },
  "baseline_not_needed": {
    "meaning": "the workspace already has a proven checkpoint or an accepted baseline",
    "hint": "Nothing to do: a baseline only bootstraps the first checkpoint. Use /cynap-push --reconcile to repair drift.",
    "retryable": false,
    "actor": "operator"
  },
  "baseline_empty": {
    "meaning": "the live managed tree holds no file",
    "hint": "A baseline records an existing tree; commit the first files ordinarily instead.",
    "retryable": false,
    "actor": "operator"
  },
  "baseline_too_large": {
    "meaning": "the live managed tree is over the 500-file or 50 MB single-commit budget",
    "hint": "This Org cannot take a baseline until a larger one is allowed; report it to Cynap.",
    "retryable": false,
    "actor": "platform"
  },
  "baseline_tree_moved": {
    "meaning": "a live object changed or disappeared while the baseline read it",
    "hint": "This workspace needs a baseline before it can publish. Do not start one and do not ask the Owner for one. Cynap has to approve it for this workspace first. Contact Cynap. After that approval, run /cynap-push --baseline again once nothing is writing to the workspace.",
    "retryable": true,
    "actor": "operator"
  },
  "baseline_path_invalid": {
    "meaning": "a live path is not a valid workspace path, or two live keys name one path",
    "hint": "Report the path to Cynap: the live tree holds an object no commit could write.",
    "retryable": false,
    "actor": "platform"
  },
  "baseline_surface_unrecorded": {
    "meaning": "a live Surface has no signed build record matching its source",
    "hint": "This workspace needs a baseline before it can publish. Do not start one and do not ask the Owner for one. Cynap has to approve it for this workspace first. Contact Cynap. After that approval, rebuild the Surface with /cynap-push --rebuild <surfaceId>, activate it, then mint the baseline.",
    "retryable": false,
    "actor": "operator"
  },
  "baseline_snapshot_conflict": {
    "meaning": "a different signed baseline snapshot already exists for this commit and could not be safely replaced",
    "hint": "Report it to Cynap with the baseline_request_id from workspace_status; do not retry.",
    "retryable": false,
    "actor": "platform"
  },
  "baseline_discarded": {
    "meaning": "the baseline commit was discarded before it was activated",
    "hint": "This workspace needs a baseline before it can publish. Do not start one and do not ask the Owner for one. Cynap has to approve it for this workspace first. Contact Cynap. After that approval, read workspace_status for the next action; run /cynap-push --baseline again only when it says so.",
    "retryable": true,
    "actor": "operator"
  },
  "baseline_not_identical": {
    "meaning": "a live file changed after the baseline was minted",
    "hint": "Discard the baseline and fix the drift through an ordinary commit. This workspace needs a baseline before it can publish. Do not start one and do not ask the Owner for one. Cynap has to approve it for this workspace first. Contact Cynap. After that approval, mint a new baseline.",
    "retryable": false,
    "actor": "operator"
  },
  "baseline_path_set_changed": {
    "meaning": "a live file was added or removed after the baseline was minted",
    "hint": "Discard the baseline. This workspace needs a baseline before it can publish. Do not start one and do not ask the Owner for one. Cynap has to approve it for this workspace first. Contact Cynap. After that approval, mint a new one from the current tree.",
    "retryable": false,
    "actor": "operator"
  }
});

export const SURFACE_LINT_RULES = Object.freeze({
  "raw_post_message": {
    "severity": "refusal",
    "fix": "Use the Surface SDK host bridge; remove direct `postMessage`."
  },
  "frame_escape": {
    "severity": "refusal",
    "fix": "Do not reach `parent`, `top`, `opener` or another frame."
  },
  "global_object_escape": {
    "severity": "refusal",
    "fix": "Read frame globals only through a named, permitted member."
  },
  "dynamic_global_access": {
    "severity": "refusal",
    "fix": "Replace the computed member of a global object with a named one."
  },
  "eval": {
    "severity": "refusal",
    "fix": "Remove string evaluation, `new Function`, and string timers."
  },
  "ext_apps_import": {
    "severity": "refusal",
    "fix": "Import the Surface SDK, never the ext-apps package directly."
  },
  "import_outside_closed_set": {
    "severity": "refusal",
    "fix": "Import only the Surface SDK, React, React DOM, or relative files inside this surface."
  },
  "require_call": {
    "severity": "refusal",
    "fix": "Use static ES imports."
  },
  "dynamic_import": {
    "severity": "refusal",
    "fix": "Import statically; a dynamic relative import must name a literal file."
  },
  "non_literal_tool_name": {
    "severity": "refusal",
    "fix": "Call an SDK tool hook with a literal tool name."
  },
  "tool_hook_escape": {
    "severity": "refusal",
    "fix": "Import and call the hook directly in the file; do not alias it away or pass it around."
  },
  "sdk_reexport": {
    "severity": "refusal",
    "fix": "Do not re-export Surface SDK tool hooks; import them where you call them."
  },
  "sdk_namespace_escape": {
    "severity": "refusal",
    "fix": "Read a namespace import only as `ns.member`."
  },
  "csp_not_empty": {
    "severity": "refusal",
    "fix": "Keep every `_meta.ui.csp` domain list empty; fetch through SDK tools."
  },
  "csp_unprovable": {
    "severity": "refusal",
    "fix": "Write `_meta.ui` as an explicit object literal, without spread or shorthand."
  },
  "surface_page_heading": {
    "severity": "refusal",
    "fix": "Remove the page-level `<h1>`; the host header owns the page title. Name a record or section with `<h2>` or below."
  },
  "query_state_key_invalid": {
    "severity": "refusal",
    "fix": "Name a `useQueryState` key with a literal matching `^[a-z][a-zA-Z0-9_]{0,39}$`."
  },
  "theme_value_unbounded": {
    "severity": "refusal",
    "fix": "Give every `defineSurfaceTheme` token a literal value of its key class (a colour, a px/rem length, a family name, an integer `100`–`900` weight or a shadow); bind `fonts` only to a static `import x from './font.woff2'`, and `density`/`motion` only to a listed literal."
  },
  "messaging_message_primitive": {
    "severity": "refusal",
    "fix": "A surface that grants `conversation_read_thread` must draw messages with `Message` or `Transcript` from `@cynap/surface-sdk`: import one and render it as an element."
  },
  "icon_name_unknown": {
    "severity": "refusal",
    "fix": "Give `<Icon>` a string-literal `name` from the IconName list, never a variable, prop, map lookup or conditional; to vary the icon branch the whole element (`{busy ? <Icon name=\"refresh-cw\" /> : <Icon name=\"truck\" />}`); do not pass `Icon` around or spread its props."
  },
  "raw_element": {
    "severity": "refusal",
    "rebuild": "warning",
    "fix": "Use the kit component instead of the raw element: `Button`, `Input`/`Checkbox`/`Switch`, `Select`, `Textarea`, `Table`, or `Section` for a heading."
  },
  "color_literal": {
    "severity": "refusal",
    "rebuild": "warning",
    "fix": "Remove hex, `rgb()`, `hsl()` and `oklch()` literals: use a kit component, or declare the colour once in the file that calls `defineSurfaceTheme` and read it as a theme variable."
  },
  "click_on_non_interactive": {
    "severity": "refusal",
    "rebuild": "warning",
    "fix": "Do not put `onClick` on a `div`, `span` or other plain element: use a kit control (`Button`), or `interactive` with `onSelect` on a `Card` or `Table`. Where neither fits, give the element a control `role` (such as `role=\"button\"`), `tabIndex={0}` and a key handler."
  },
  "undeclared_tool": {
    "severity": "refusal",
    "fix": "Declare every tool the surface calls in `tools.json`, including `automation_run_status` for a `useMutation` on an automation (a conversation command settles inline and needs none)."
  },
  "query_on_write_tool": {
    "severity": "refusal",
    "fix": "Call a mediated write with `useMutation`, never `useQuery`."
  },
  "mutation_on_read_tool": {
    "severity": "refusal",
    "fix": "Read with `useQuery`; `useMutation` takes only a mediated write."
  },
  "write_via_use_tool": {
    "severity": "warning",
    "fix": "Prefer `useMutation` for a mediated write: it polls the run and settles from its terminal status."
  },
  "tool_not_app_visible": {
    "severity": "refusal",
    "fix": "Declare only app-visible tools in `tools.json`."
  },
  "sub_tool_not_readable": {
    "severity": "refusal",
    "fix": "Grant a query-data dispatcher only read sub-tools."
  },
  "unbounded_mediated_write": {
    "severity": "refusal",
    "fix": "Bound a mediated write with `automationIds` and `triggerActions`."
  },
  "direct_write_not_admissible": {
    "severity": "refusal",
    "fix": "A surface may not declare a direct write; use a bounded mediated write."
  },
  "bounds_on_non_mediated_tool": {
    "severity": "refusal",
    "fix": "Put `automationIds`/`triggerActions` only on a mediated write."
  },
  "bounds_on_conversation_command": {
    "severity": "refusal",
    "fix": "Declare a conversation command without `automationIds`/`triggerActions`: it is not an automation grant."
  },
  "conversation_command_undeclared_args": {
    "severity": "refusal",
    "fix": "This conversation command has no declared argument keys in the app-visible projection; regenerate the projection (`pnpm codegen:app-visible-tools`)."
  },
  "duplicate_tool": {
    "severity": "refusal",
    "fix": "Declare each tool once in `tools.json`."
  },
  "manifest_schema": {
    "severity": "refusal",
    "fix": "Correct the manifest to its schema; unknown keys are refused."
  },
  "duplicate_route": {
    "severity": "refusal",
    "fix": "Give every route a unique `path`."
  },
  "duplicate_view": {
    "severity": "refusal",
    "fix": "Give every route a unique `view`."
  },
  "duplicate_path": {
    "severity": "refusal",
    "fix": "Remove the duplicated source path."
  },
  "missing_file": {
    "severity": "refusal",
    "fix": "Restore `index.tsx`, `routes.json` and `tools.json`."
  },
  "disallowed_file": {
    "severity": "refusal",
    "fix": "Keep only code, the two manifests and image/font assets in the surface directory; data belongs in the org database and automation handlers belong under automations/handlers/<id>/ at the workdir root, never inside surfaces/<id>/."
  },
  "file_too_large": {
    "severity": "refusal",
    "fix": "Shrink the file under the per-file cap."
  },
  "source_too_large": {
    "severity": "refusal",
    "fix": "Shrink the surface source under the 768 KiB total."
  },
  "not_utf8": {
    "severity": "refusal",
    "fix": "Encode source text as UTF-8."
  },
  "esbuild": {
    "severity": "refusal",
    "fix": "Fix the compile error at the reported file and line."
  },
  "esbuild_stalled": {
    "severity": "refusal",
    "fix": "Re-run `/cynap-push` once; report the request id if it repeats."
  },
  "bundle_over_cap": {
    "severity": "refusal",
    "fix": "Reduce inlined assets or imports."
  },
  "bundle_near_cap": {
    "severity": "warning",
    "fix": "The bundle is over 85% of its cap; trim assets or imports before it refuses."
  },
  "signing_key_unpinned": {
    "severity": "refusal",
    "fix": "Report the request id to Cynap; the builder could not sign."
  },
  "too_many_surfaces": {
    "severity": "refusal",
    "fix": "Push one surface directory per commit."
  },
  "surface_id": {
    "severity": "refusal",
    "fix": "Name the surface directory with a lowercase slug of 2–40 characters."
  },
  "source_unreadable": {
    "severity": "refusal",
    "fix": "Re-run `/cynap-push`; report the request id if it repeats."
  },
  "surface_not_found": {
    "severity": "refusal",
    "fix": "Rebuild only a surface that exists."
  },
  "receipt_invalid": {
    "severity": "refusal",
    "fix": "Report the request id to Cynap."
  },
  "lease_unavailable": {
    "severity": "refusal",
    "fix": "Re-run `/cynap-push` once."
  },
  "build_in_progress": {
    "severity": "refusal",
    "fix": "Wait for the other build for this org, then re-run once."
  },
  "builder_throttled": {
    "severity": "refusal",
    "fix": "Re-run `/cynap-push` in a few seconds."
  },
  "builder_timeout": {
    "severity": "refusal",
    "fix": "Re-run `/cynap-push` once; if it repeats, shrink the surface."
  },
  "builder_unavailable": {
    "severity": "refusal",
    "fix": "Re-run `/cynap-push` once; report the request id if it repeats."
  },
  "deadline": {
    "severity": "refusal",
    "fix": "Re-run `/cynap-push`; the request had too little time left to build."
  }
});
