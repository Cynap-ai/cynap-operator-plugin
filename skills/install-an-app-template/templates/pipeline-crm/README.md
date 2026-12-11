# Pipeline CRM

A sales pipeline for a small team: leads, the follow-up commitments made on them, the touchpoints logged against them, and the delivery handoff after a won lead. A Record App at `/pipeline` lists the leads and shows each one's commitments, handoffs and touchpoints.

## What it adds to an Org

| Org path | From | How |
|---|---|---|
| `context/schema.json` | `merge/schema.additions.json` | 4 entities (`sales_lead`, `sales_commitment`, `delivery_handoff`, `sales_touchpoint`) and 3 relationships appended |
| `solutions.json` | `merge/solutions.entry.json` | one `pipeline-crm` Solution appended, owning the 4 entities |
| `context/business-map-capabilities.json` | `merge/business-map-capability.entry.json` | one capability appended; the file is created when absent |
| `portal/config.json` | `merge/portal-record-app.json` | the `native-pipeline.pipeline` Record App appended at `/pipeline`; a minimal config is created when absent |
| `checks/pipeline-crm.check.json` | `files/checks/` | copied |

Nothing else is written: no automations, flows, bots, commands or seed data. Records are created and edited by the Org's own people and automations.

## Installing

Follow the `install-an-app-template` skill to apply the exact released id. An Org without a schema gets its first schema with a temporary suite. A checks-only commit removes that suite before the App commit installs the remaining files and the final suite. An Org with a schema gets a schema-only commit if it needs additions.
