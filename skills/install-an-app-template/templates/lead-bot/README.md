# Lead bot

A chat bot for the business's website. It answers visitors from two public documents the Owner approved: the answers and the stock list. It says when it does not know.

## What it adds to an Org

| Org path | From | How |
|---|---|---|
| `solutions.json` | `merge/solutions.entry.json` | one `lead-bot` Solution appended, owning the flow and the bot |
| `context/business-map-capabilities.json` | `merge/business-map-capability.entry.json` | one capability row, owed to a later Owner write |
| `communication/bots.json` | `merge/communication-bot.entry.json` | one website bot appended; the file is created when absent |
| `communication/flows/lead-bot/flow.json` | `files/communication/flows/` | the bot's flow, created |
| `checks/lead-bot.check.json` | `files/checks/` | the App suite, created |

One commit carries all of it, so the bot never goes live without its Solution. No record types, automations, Record App or seed data. `context/schema.json` and `portal/config.json` are never touched.

## What the operator asks the Owner for

The template carries no facts about the business. Ask the Owner for these, and write them down only as the Owner confirmed them:

| Fact | Where it goes |
|---|---|
| The answers visitors may read, with how to reach the business | `context/public/lead-bot/answers.md` |
| What is in stock, and the date of that list | `context/public/lead-bot/stock.md`, with the date on the first line |
| The website address | `approved_origins` in `communication/webchat/lead-bot.json` |

**Everything under `context/public/lead-bot/` can be read by anyone on the internet.** Put nothing there that the Owner would not print on the website.

## Installing

Follow the `install-an-app-template` skill. The two documents and the website address are not part of the install: each is an ordinary change with its own approval, before the Request is claimed or after it is delivered. Put the documents in first, then turn the chat on with the `install-website-chat` skill. The bot cannot be reached from a website until that last change is approved.

## Known limits

- It takes no bookings and no contact details, and it cannot pass a visitor to the team. It says so when asked.
- Stock is only as fresh as the document. The bot always says the list's date.
- It cannot be uninstalled yet: `remove` refuses it with `uninstall_unsupported`.
