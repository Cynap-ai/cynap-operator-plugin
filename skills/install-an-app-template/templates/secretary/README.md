# Secretary

Books, moves and cancels appointments as `booking` records in the Org's own database, inside the business hours and timezone the Owner confirmed. It reads and writes no calendar: a booking is not a calendar event.

## What it adds to an Org

| Org path | From | How |
|---|---|---|
| `context/schema.json` | `merge/schema.additions.json` | the `booking` entity and 0 relationships appended |
| `solutions.json` | `merge/solutions.entry.json` | one `secretary` Solution appended, owning the entity and its 2 automations |
| `context/business-map-capabilities.json` | `merge/business-map-capability.entry.json` | one capability appended; the file is created when absent |
| `automations/handlers/secretary-bookings-read/` | `files/automations/handlers/` | `config.json`, `handler.ts`, `preview-input.json` |
| `automations/handlers/secretary-bookings-write/` | `files/automations/handlers/` | `config.json`, `handler.ts`, `preview-input.json` |
| `checks/secretary-bookings-read.check.json`, `checks/secretary-bookings-write.check.json` | `files/checks/` | each handler's own suite, created with its handler |
| `checks/secretary.check.json` | `files/checks/` | the App suite, created by the App commit |

No Record App, flow, bot or seed data. `portal/config.json` is never touched.

## Installing

Follow the `install-an-app-template` skill. The planner orders the commits: schema, a checks cleanup when the schema was the Org's first, one commit per handler sorted by id, then the App. Each handler commit needs its own Preview and the Owner's activation before the next step.

## Known limits

**Booking, rescheduling and cancelling are refused today.** The `app_id` line in `solutions.json` records which App this is. It does not open these three writes. They stay refused until the App declares a decision deadline for each one, returns only an outcome and an id, and has its own proof that no customer details reach the logs. Do not add a deadline on its own.
