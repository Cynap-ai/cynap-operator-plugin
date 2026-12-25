// What to print about an Org's website chats and mailboxes, from `workspace_status.channels`. Shared by
// /cynap-status and /cynap-activate, so a commit that is live while its channel is not never reads as plain success.
import { cleanText } from './effect-disclosure.mjs';

const CHANNEL_NAMES = { webchat: 'website chat', email: 'mailbox' };
const CHANNEL_STATES = { not_set_up: 'not set up', outdated: 'on, but not with the live settings', still_on: 'removed, but still on' };

/** Each website chat or mailbox that is not on, or that they could not be read. A channel that is on prints nothing. */
export function channelLines(channels) {
  if (!Array.isArray(channels)) return ['channels: could not be read; run /cynap-status again before you rely on a website chat or mailbox'];
  return channels.filter(({ state }) => state !== 'on').flatMap((row) => [
    `${CHANNEL_NAMES[row.channel] ?? cleanText(row.channel, 40)} ${cleanText(row.bot_slug, 100)}: ${CHANNEL_STATES[row.state] ?? cleanText(row.state, 40)} (${cleanText(row.reason, 100)})`,
    `  next: ${cleanText(row.remedy, 600)}`,
  ]);
}
