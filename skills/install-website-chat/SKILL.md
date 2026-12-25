---
name: install-website-chat
description: Put a customer's website chat widget live — author the webchat bot, its page-origin binding file and a guest-safe flow, activate them, then hand the customer the one-line install snippet (direct paste or a tag manager).
---

# install-website-chat — Website chat, from config to a pasted snippet

Use this when a customer wants the chat widget on their own website. The widget is configuration: two
commits, an Owner approval for each, and one line the customer pastes into their site. There is no form to fill in
and no SQL to run.

## 1. Author the files

The first commit holds the bot, its flow and its Solution. The second holds the binding file alone.

1. **The bot**, in `communication/bots.json`: `channel: "webchat"`, `conversation_mode: "native"`,
   `audience: "external"`, a `conversation_config_generation`, and an `entry_flow_id`.
2. **The flow**, `communication/flows/<flow-id>/flow.json`. A website visitor is always a `public` sender, so
   the flow must stay inside the public ceiling: `tools` only `events_emit` and `conversation_request_handoff`,
   no `subagents`, no `fallback_dispatch`, and every `context_preload` or `context_allowlist` path under
   `public/<flow-id>/`. A push that breaks any of these is refused with `public_reach_exceeds_ceiling`, which
   names what to remove. Keep the flow inert and tool-light until the customer has seen it work.
3. **The binding file**, `communication/webchat/<bot-slug>.json` (the file name is the bot slug):

```json
{
  "v": 1,
  "bot_slug": "site-chat",
  "approved_origins": ["https://www.example.com"],
  "presentation": {}
}
```

The Solution that owns the bot must list the bot's slug under `bots` in `solutions.json`, and be live before you
activate the binding. Without that the binding commit is refused and nothing goes live.

### Presentation tokens

`presentation` controls how the widget looks. Every token is optional; `{}` gives the platform defaults. An
unknown key is refused when you push, with the token named.

```json
{
  "v": 1,
  "bot_slug": "site-chat",
  "approved_origins": ["https://www.example.com"],
  "presentation": {
    "accent": "#0f766e",
    "title": "Riverside Dental",
    "greeting": "Hi! Ask us anything about appointments, prices or opening hours.",
    "launcher_label": "Chat with us",
    "launcher_side": "end",
    "locale": "auto",
    "privacy_url": "https://www.example.com/privacy"
  }
}
```

| Token | Rule | When left out |
| --- | --- | --- |
| `accent` | `#rrggbb`. Refused when neither white nor near-black text reaches 4.5:1 on it, and when it is under 3:1 against the white panel. | `#0f766e` |
| `title` | 1 to 40 characters, one line. | "Chat", in the Visitor's language |
| `greeting` | 0 to 280 characters, plain text. `""` means no greeting bubble. | a generic greeting, in the Visitor's language |
| `launcher_label` | 0 to 24 characters. `""` means the icon alone. | icon alone |
| `launcher_side` | `end` or `start`. `end` is the right on a left-to-right page and the left on a right-to-left one. | `end` |
| `locale` | `auto`, `en` or `he`. `auto` follows the page's `<html lang>`: Hebrew when it starts with `he`, otherwise English. | `auto` |
| `privacy_url` | An `https://` URL of at most 512 characters, with no username or password. It becomes the "privacy notice" link in the AI disclosure. | no link |

- `title`, `greeting` and `launcher_label` are shown as written, in one language. The widget's own text
  (buttons, states, the AI disclosure) follows `locale`.
- Text is shown as plain text. Markup, images and links inside a token are not rendered.

## 2. Approved origins — exact page origins

- An origin is `https://` + host + optional port. No path, no trailing slash, no wildcard, lowercase only.
- `https://www.example.com` and `https://example.com` are **two origins**. List both if the site serves both,
  or redirect one to the other and list only the canonical one.
- A staging or preview host is its own origin. Add it only for a controlled test, then remove it.
- `http://` and hosts without a dot are refused.
- Changing the list, or any presentation token, is a new commit to the binding file plus an Owner activation.
- **Any change to `approved_origins` or `presentation` interrupts Visitors who have the chat open.** Their next
  message is marked "Not sent" and the widget says "This chat was updated. Send again to start a new chat." The
  earlier messages stay on screen, read-only. Sending again starts a new Conversation: the earlier one is not
  carried over, and a reply to it no longer reaches that tab. Batch branding edits and make them at a quiet hour.
- A Visitor on a page whose origin you removed cannot start a new chat from that page.
- If an approved page is itself shown inside another site's frame (a site-builder editor preview), the chat does
  not render there. That is expected.

## 3. Push and activate

1. Push the bot, the flow and `solutions.json` in one commit, and run `/cynap-activate <sha>`.
2. Push `communication/webchat/<bot-slug>.json` in a commit of its own, and run `/cynap-activate <sha>`.
3. Run `/cynap-status`. The chat is on when no line says otherwise.

The Owner's approval of each commit on the Changes page is the only consent needed. A binding file beside
a file whose activation finishes in the background (`solutions.json`, automations and their handlers, `.json` files
under `context/`, analytics, operations conditions, AI settings) is refused with `binding_change_not_alone`, which
names those files. A commit may change one channel binding file at a time.

Before anything goes live, the activation checks the website's domain and the Solution. A refusal
(`webchat_provisioning_failed`) leaves everything as it was. `/cynap-status` prints the reason and the fix under
`last failure`; then activate the same commit again, unless it asks for a new one.

If the commit went live but the chat is not on, `/cynap-activate` and `/cynap-status` print the chat with its state,
the reason and what to do:

- `not set up`: the chat is not on.
- `on, but not with the live settings`: the chat is on with its earlier look, websites, bot or flow. A change to the
  bot or its flow after the binding also reads this way until you commit the binding again.
- `removed, but still on`: you removed the chat, and it still answers.

To try again, commit the binding file with any byte changed. Pushing the same bytes does nothing. For a removed chat
that is still on, commit the binding again, then delete it again.

Deleting the binding file and activating turns the chat off: an open chat then shows "This chat is no
longer available." and takes no more messages. The installation id is never reused.

## 4. Hand the customer the snippet

```html
<script async src="https://<widget-host>/v1/loader.js" data-widget-id="wcw_<id>"></script>
```

The id is public; it is not a secret. No command prints the snippet: the Owner copies the exact line from the
website chat card under Integrations in the portal, which shows it once the chat is on.

**Direct paste (default).** Paste the line before `</body>` on every page that should show the chat. A site
builder's "custom code, footer" or "before body end" field is the same thing. Placing it in `<head>` also works.

**Google Tag Manager.** Tags, New, **Custom HTML**. Paste the same one line. Trigger **All Pages**, firing
**Once per page**, leave "Support document.write" unchecked, publish the container. Do not use the Custom
Template gallery. After the customer publishes, open the live page and confirm the chat button appears; if the
button does not appear, the tag manager dropped the `data-widget-id` attribute, so use direct paste.

## 5. If the customer's site sends a Content-Security-Policy

Allow the widget host in three directives: `script-src https://<widget-host>`, `frame-src https://<widget-host>`
and `connect-src https://<widget-host>`. No other directive needs to change. A page with no policy needs nothing.

`connect-src` is only for the chat button's look (accent, label, side). Without it the button stays in the
default style and the chat still works.

## 6. Check it before you call it done

Open the customer's page on an approved origin, open the chat and send one message. A page on an origin that is
not approved, or the `www` form when only the apex is approved, must not show the chat. Never test a live
customer's conversation by asking the customer to type into it.
