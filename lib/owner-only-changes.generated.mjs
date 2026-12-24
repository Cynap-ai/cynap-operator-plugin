// GENERATED — DO NOT EDIT. Run scripts/build-owner-only-changes.mjs.
export const OWNER_ONLY_REASON_TEXT = Object.freeze({
  "request_bound": "it belongs to a Request",
  "test_machine": "it is an automatic approval on the platform test Org",
  "external_author": "an external operator prepared it",
  "sender_bindings": "it changes which people a bot recognizes (`communication/sender-bindings.json`)",
  "ai_budget": "it changes the AI budget (`config/ai.json`)",
  "gate_change": "it changes, replaces, deletes or renames an existing check (`checks/`)",
  "public_route": "it changes a website chat or an email address (`communication/webchat/` or `communication/email/`)",
  "unclassified": "Cynap could not tell whether it is one of the changes only an Owner approves",
  "input_invalid": "Cynap did not get everything it needs to check who may approve it"
});
