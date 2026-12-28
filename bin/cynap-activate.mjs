#!/usr/bin/env node
import { cleanText, operatorEffectOutput } from '../lib/effect-disclosure.mjs';

import { pathToFileURL } from 'node:url';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveWorkingDir, stablePortForSlug } from '../lib/connect.mjs';
import { runActivation } from '../lib/activation-run-client.mjs';
import { ACTIVATE_GRANT_PATH, CONTROL_FILE, CONTROL_HEADER } from './operator-proxy.mjs';
import { runPreview } from './cynap-preview.mjs';
import { describeReady } from '../lib/activation-readiness.mjs';
import { channelLines } from '../lib/channel-lines.mjs';
import { describeOwnerOnly, formatPreviewFailure, formatRefusal, FROZEN_CHAIN_NEXT_STEP, PLUGIN_OUTDATED_EXIT_CODE } from '../lib/format-refusal.mjs';
import { resolveOrgSlug } from '../lib/workspace-sync.mjs';
import { applyGlobalFlags } from '../lib/cli-globals.mjs';

const USAGE = 'Usage: cynap-activate.mjs <64-character-commit-sha> [--auto] [--json]\n       cynap-activate.mjs --through <64-character-commit-sha> [--json]';
const SHA = /^[a-f0-9]{64}$/i;

/** One commit by sha. `--through <sha>` is the same activation, named for a chain's tip. */
export function parseActivateArgs(argv) {
  const count = (flag) => argv.filter((arg) => arg === flag).length;
  const throughAt = argv.indexOf('--through');
  const throughSha = throughAt === -1 ? undefined : argv[throughAt + 1];
  const rest = argv.filter((_, i) => i !== throughAt && (throughAt === -1 || i !== throughAt + 1));
  const flags = ['--json', '--auto'];
  const json = rest.includes('--json');
  const auto = rest.includes('--auto');
  const positional = rest.filter((arg) => !flags.includes(arg));
  if (flags.some((flag) => count(flag) > 1) || count('--through') > 1 ||
      rest.some((arg) => arg.startsWith('--') && !flags.includes(arg))) {
    throw new Error(USAGE);
  }
  if (throughAt !== -1) {
    if (auto) throw new Error(USAGE);
    if (positional.length !== 0 || !SHA.test(throughSha ?? '')) throw new Error(USAGE);
    return { commitSha: throughSha.toLowerCase(), json, auto: false };
  }
  if (positional.length !== 1 || !SHA.test(positional[0])) throw new Error(USAGE);
  return { commitSha: positional[0].toLowerCase(), json, auto };
}

/** The portal's acceptance answers within the proxy's activation call budget plus its outcome margin. */
const GRANT_ACCEPT_TIMEOUT_MS = 60_000;
/** The portal's refusal reason is a closed code; anything else is dropped, never printed. */
const GRANT_REASON_CODE = /^[a-z_]{1,64}$/;
/** The proxy's own 503s while it signs in: nothing reached the portal. */
const PROXY_NOT_READY = new Set(['operator_authorization_pending', 'operator_login_timed_out']);

/** `--auto` on a grant Org: the portal accepts the prefix as the test Org's Owner persona, or refuses. */
export async function acceptGrantAutomatically({ slug, commitSha, fetchImpl = fetch }) {
  const nonce = readFileSync(join(resolveWorkingDir(slug), CONTROL_FILE), 'utf8').trim();
  if (!nonce) throw new Error('operator activation: local control nonce is missing; run /cynap-connect again.');
  const response = await fetchImpl(`http://127.0.0.1:${stablePortForSlug(slug)}${ACTIVATE_GRANT_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [CONTROL_HEADER]: nonce },
    body: JSON.stringify({ through_sha: commitSha }),
    signal: AbortSignal.timeout(GRANT_ACCEPT_TIMEOUT_MS),
  });
  const body = await response.json().catch(() => null);
  if (response.status === 503 && PROXY_NOT_READY.has(body?.error)) {
    throw Object.assign(new Error('the operator proxy is not signed in yet'), { reason: body.error });
  }
  // The portal names its own refusals; a 401, a rate limit or a bare gateway status is not an answer.
  if (response.status === 401 || response.status === 429 ||
      ([502, 503, 504].includes(response.status) && /^http_/.test(body?.error ?? 'http_'))) {
    throw Object.assign(new Error(`the automatic acceptance got HTTP ${response.status}`), { status: response.status });
  }
  if (!response.ok || typeof body?.activation_grant_id !== 'string') {
    const code = typeof body?.error === 'string' ? body.error : `http_${response.status}`;
    // `failureCode` is the field the closed output projection keeps; a `reason` key would be dropped there.
    return { ok: false, code,
      ...(typeof body?.reason === 'string' && GRANT_REASON_CODE.test(body.reason) ? { failureCode: body.reason } : {}),
      ...(typeof body?.code === 'string' ? { failure_code: body.code } : {}),
      ...(typeof body?.activation_grant_id === 'string' ? { activation_grant_id: body.activation_grant_id } : {}) };
  }
  // The server derives the grant's commits from `through_sha`, oldest first, and can end them early.
  return { ok: true, activation_grant_id: body.activation_grant_id, acceptance: body.acceptance,
    shas: Array.isArray(body.shas) ? body.shas : [],
    ...(typeof body.stopped?.reason === 'string' ? { stopped: body.stopped } : {}) };
}

/** The line for an error that is not a refusal: name the cause, never just a bare code. */
export function describeActivateCrash(error) {
  const code = operatorEffectOutput(error).code ?? 'activation_failed';
  // undici's `fetch failed` hides the network fault in `cause.code` (a TLS or DNS fault): name it,
  // or the operator cannot tell what broke.
  const causeCode = typeof error?.cause?.code === 'string' ? error.cause.code : null;
  const message = String(error?.message ?? '');
  const reason = cleanText(causeCode ? `${message} (${causeCode})` : message, 200);
  return `cynap-activate: failed (${code})${reason ? `: ${reason}` : ''}\n`;
}

const NOT_ACTIVATED_HINTS = {
  baseline_required: 'live files this commit changes or deletes differ from the recorded live version, or have none, so activation would refuse the whole commit. Cynap repairs them: stop and hand off to platform on-call with the listed paths.',
};

/** Stops a Retry on Changes meets again. Only these replace the retry advice. */
const NO_RETRY_HINTS = {
  needs_baseline: 'live files this Change replaces or deletes differ from the recorded live version, or have none. Nothing was written, and a Retry is refused until they are repaired: hand off to platform on-call with the listed paths.',
};

const short = (sha) => sha.slice(0, 7);

const ABSENT_LINES = {
  away: 'the operator proxy is not answering (an update, a restart or a new sign-in); still waiting. If it does not come back, run /cynap-connect; this command carries on.',
  login_timed_out: 'the operator sign-in timed out; still waiting. Run /cynap-connect; this command carries on.',
  signed_out: 'the operator session ended; still waiting. Finish the sign-in in the browser; if no page opened, run /cynap-status to open it. This command carries on. An approval already given does not depend on it.',
};

/** One line for one event of the wait. */
export function describeEvent(event) {
  switch (event.state) {
    case 'proxy_absent': return ABSENT_LINES[event.kind];
    case 'plugin_updating': return 'the plugin is updating itself; still waiting. If this stays, run /reload-plugins.';
    case 'chain_frozen': return `the chain is frozen; still waiting. next: ${FROZEN_CHAIN_NEXT_STEP}`;
    case 'finishing': return `the approval ended, but commit ${event.commit} of ${event.total} had already started; finishing it`;
    case 'activating': return `${event.covers ? '' : 'an earlier approval is going live first: '}activating commit ${event.commit} of ${event.total}`;
    case 'ended_before': return `an earlier approval ${describeEnd(event)}. ${noRetryHint(event) ?? 'Retry it on Changes, or approve again.'}`;
    case 'first_commit_first': return `waiting: commit ${short(event.commit_sha)} is going live first, with no approval needed now`;
    case 'next_action_changed': return event.kind === 'handler_preview_required'
      ? `commit ${short(event.commit_sha)} needs a new preview; running it`
      : event.kind === 'owner_approval_required' ? (event.code === 'approver_seat_required'
        ? 'this seat can no longer approve; an Owner, an Admin or a person given Approve changes still can on Changes; still waiting'
        : 'only an Owner can approve this on Changes; still waiting')
      : `commit ${short(event.commit_sha)} now needs something else first (${event.kind}); still waiting. See /cynap-status.`;
    case 'approval_needed': return `waiting for ${event.admin_may_approve ? 'an Owner, an Admin or a person given Approve changes' : 'an Owner'} to approve on Changes:\n${event.url}`;
    case 'owner_needed': return `only an Owner can approve this:\n${describeOwnerOnly(event.owner_only)}\nnext: send this link to an Owner; still waiting:\n${event.url}`;
    case 'approver_unknown': return `could not check whether this needs an Owner. The Changes page shows who can approve; still waiting:\n${event.url}`;
    default: return String(event.state);
  }
}

const noRetryHint = ({ reason }) => (Object.hasOwn(NO_RETRY_HINTS, reason ?? '') ? NO_RETRY_HINTS[reason] : null);

function describeEnd({ code, at_commit: at, total, reason }) {
  return `${code === 'activation_expired' ? 'expired' : 'stopped'} at commit ${at} of ${total}${reason ? ` (${reason})` : ''}`;
}

/** The last lines of a run. Only a live commit reads as success, and never alone while a website chat or mailbox is not on. */
export function describeResult(result) {
  if (result.ok === true) {
    const ready = result.ready && result.ready !== 'unknown' ? `\n${describeReady(result.ready)}` : '';
    return `${result.already_live ? 'already live' : 'live'}: commit ${short(result.commit_sha)}${ready}\n${channelLines(result.channels).map((line) => `${line}\n`).join('')}`;
  }
  if (result.read_failed === true) {
    return `cynap-activate: ${result.code}: ${result.failure_message ?? 'the platform could not be read'}\n` +
      `${result.waiting ? 'An approval on the Changes page is not affected.\n' : ''}next: run the same command again: /cynap-activate ${result.commit_sha}\n`;
  }
  if (result.code === 'activation_stopped' || result.code === 'activation_expired') {
    return `cynap-activate: ${result.code}: ${describeEnd(result)}; still pending: ${result.remaining.map(short).join(', ')}\n` +
      (noRetryHint(result) ? `next: ${noRetryHint(result)}\n` : `next: /cynap-status says why. Fix that, then Retry on Changes${result.changes_url ? ` at ${result.changes_url}` : ''} and run /cynap-activate ${result.commit_sha}\n`);
  }
  if (result.code === 'note_waiting') {
    return `not activated: commit ${short(result.first_commit)} is an operator note and stands first. ${result.message}\n` +
      // The server does not say whether a delivery is still under way, so the advice must hold in both cases.
      'next: push one more operator note; while an approved Request is still being delivered (up to about 70 minutes), push it after that' +
      `${result.changes_url ? `, or an Owner approves commit ${short(result.commit_sha)} on Changes: ${result.changes_url}` : ''}\n` +
      `then run /cynap-activate ${result.commit_sha} again\n`;
  }
  if (result.code === 'not_activated') {
    const { kind } = result.next_action;
    return `not activated (${kind}): ${NOT_ACTIVATED_HINTS[kind] ?? 'see /cynap-status for the next step.'}\n${result.changes_url ? `changes: ${result.changes_url}\n` : ''}`;
  }
  if (result.status === 'fail') return `cynap-activate: ${formatPreviewFailure(result)}\n`;
  if (typeof result.status === 'string') {
    return `cynap-activate: preview_not_passed: the preview of commit ${short(result.commit_sha)} ended ${result.status}. Read /cynap-preview status ${result.attemptId}, then run this command again.\n`;
  }
  return formatRefusal(result, { command: 'cynap-activate' });
}

/** The CLI builds these from typed fields; every other answer goes through the closed projection. */
const OWN_RESULTS = new Set(['activation_stopped', 'activation_expired', 'not_activated', 'note_waiting']);

export async function main(argv = process.argv.slice(2)) {
  const { commitSha, json, auto } = parseActivateArgs(argv);
  const print = (value, text) => process.stdout.write(json ? `${JSON.stringify(value)}\n` : text);
  const result = await runActivation({
    slug: resolveOrgSlug(), commitSha, auto, previewRunner: runPreview, acceptFn: acceptGrantAutomatically,
    say: (event) => print(event, `${describeEvent(event)}\n`),
    onProgress: (status) => { const safe = operatorEffectOutput(status); print(safe, `preview: ${safe.status ?? 'unknown'}\n`); },
  });
  const safe = result.ok === true || result.read_failed === true || OWN_RESULTS.has(result.code) ? result : operatorEffectOutput(result);
  // The outdated text names versions the closed projection drops.
  print(safe, describeResult(result.code === 'plugin_outdated' ? result : safe));
  if (result.ok !== true) process.exitCode = result.code === 'plugin_outdated' ? PLUGIN_OUTDATED_EXIT_CODE : 1;
  return safe;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  applyGlobalFlags(import.meta.url);
  main().catch((error) => {
    process.stderr.write(describeActivateCrash(error));
    process.exitCode = error?.code === 'plugin_outdated' ? PLUGIN_OUTDATED_EXIT_CODE : 1;
  });
}
