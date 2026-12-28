// /cynap-activate follows one commit until it is live: every handler commit of the batch is
// previewed, the Changes page opens once, and no absence of the proxy ends the wait. Every read
// goes through the real `mcpCall`, against a scripted platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as client from '../lib/activation-run-client.mjs';
import { proxyAbsence, runActivation, SIGNED_OUT_RETRY_MS, SLOW_AFTER_MS } from '../lib/activation-run-client.mjs';
import { describeEvent, describeResult } from '../bin/cynap-activate.mjs';
import { operatorEffectOutput } from '../lib/effect-disclosure.mjs';
import { OWNER_ONLY_REASON_TEXT } from '../lib/owner-only-changes.generated.mjs';
import { runPreview } from '../bin/cynap-preview.mjs';
import { forwardPreviewRequest } from '../bin/operator-proxy.mjs';

const [A, B, C] = ['a', 'b', 'c'].map((letter) => letter.repeat(64));
const LINK = `https://cynap.ai/cynap-e2e/changes?through=${B}`;
const G1 = '00000000-0000-4000-8000-000000000001';
const G2 = '00000000-0000-4000-8000-000000000002';

const grant = (status, over = {}) => ({ id: G1, status, cursor: 0, total: 2, shas: [A, B], stopped_reason: null, ...over });

/** The status the server gives: only the first pending commit is judged, later ones are blocked. */
function statusOf({ pending = [A, B], live = null, recent = [], head = { kind: 'step_up_and_activate' }, activating = null, activation_grant = null } = {}) {
  return { ok: true, org_slug: 'cynap-e2e', changes_url: 'https://cynap.ai/cynap-e2e/changes',
    base_ref: live ? { kind: 'commit', value: live } : { kind: 'digest', value: 'd' }, recent,
    head_state: activating ? { activating } : null, activation_grant,
    chain: pending.map((sha, position) => ({ sha, position })),
    pending: pending.map((commit_sha, i) => ({ commit_sha, state: commit_sha === activating ? 'activating' : 'pending_activation',
      next_action: commit_sha === activating ? null : i === 0 ? head : { kind: 'blocked_by_chain' } })).reverse() };
}
const activated = (sha) => ({ sha, outcome: 'activated' });
const bothLive = (over = {}) => statusOf({ pending: [], live: B, recent: [activated(B), activated(A)], ...over });

const http = (status, body) => ({ status, ok: status < 400, text: async () => JSON.stringify(body), json: async () => body });
const dropped = (code) => new TypeError('fetch failed', { cause: { code } });
const RECONNECTING = http(503, { error: 'operator_authorization_pending' });
const LOGIN_TIMED_OUT = http(503, { error: 'operator_login_timed_out', message: 'sign-in timed out' });
const SIGNED_OUT = http(401, { error: 'operator_consent_required', outcome: 'timeout', message: 'nobody signed in' });

/**
 * A platform whose `workspace_status` takes the next scripted step (the last one repeats). A step is
 * a status, an HTTP answer or an Error to throw. `commits` answers a full `workspace_get_commit`,
 * `stat` one that asks for the header only, `requests` a `request_get`.
 */
async function run(steps, { commits = {}, stat = {}, requests = {}, ...options } = {}) {
  const seen = { events: [], opened: [], reads: [], waits: [] };
  let clock = 0;
  const queue = [...steps];
  const answer = (name, args) => {
    if (name === 'workspace_status') return queue.length > 1 ? queue.shift() : queue[0];
    if (name === 'request_get') return requests[args.id];
    if (args.stat_only) return stat[args.sha] ?? { ok: true, state: 'pending', commit: { request_id: null } };
    return commits[args.sha] ?? { ok: true };
  };
  const fetchImpl = async (_url, init) => {
    const { name, arguments: args } = JSON.parse(init.body).params;
    seen.reads.push(name);
    const step = answer(name, args);
    const value = typeof step === 'function' ? step() : step;
    if (value instanceof Error) throw value;
    return typeof value.json === 'function' ? value : http(200, { result: { structuredContent: value } });
  };
  const result = await runActivation({ slug: 'cynap-e2e', commitSha: B, fetchImpl,
    wait: async (ms) => { seen.waits.push(ms); clock += ms; if (seen.waits.length > 5000) throw new Error('the wait never ended'); },
    now: () => clock, open: (url) => seen.opened.push(url), probeHealth: async () => ({ ok: true, pid: 1, credExpiresAt: 'x' }),
    say: (event) => seen.events.push(event), previewRunner: async () => ({ status: 'pass' }), ...options });
  return { result, ...seen, lines: seen.events.map(describeEvent) };
}

/** A commit whose handler has no standing pass until `passed()`. */
const needsPreview = (passed) => () => (passed() ? { ok: true }
  : { ok: false, code: 'handler_preview_required', automation_id: 'h', message: 'no pass' });
const never = () => false;

test('one click covers both: each handler commit is previewed in order, the page opens once, the wait ends live', async () => {
  const previews = [];
  const waiting = () => statusOf({ head: { kind: previews.includes(A) ? 'step_up_and_activate' : 'handler_preview_required' } });
  const { result, opened, lines } = await run([waiting, waiting,
    statusOf({ activation_grant: grant('approved') }),
    statusOf({ activating: A, activation_grant: grant('running') }),
    statusOf({ pending: [B], live: A, activating: B, activation_grant: grant('running', { cursor: 1 }) }),
    bothLive({ activation_grant: grant('completed', { cursor: 2 }) })],
  { commits: { [A]: needsPreview(() => previews.includes(A)), [B]: needsPreview(() => previews.includes(B)) },
    previewRunner: async ({ automationId, commitSha }) => { assert.equal(automationId, 'h'); previews.push(commitSha); return { status: 'pass' }; } });
  assert.deepEqual(previews, [A, B]);
  assert.deepEqual(opened, [LINK]);
  assert.deepEqual(lines, [`waiting for an Owner to approve on Changes:\n${LINK}`, 'activating commit 1 of 2', 'activating commit 2 of 2']);
  assert.equal(result.ok, true);
  assert.match(describeResult(result), /^live: commit bbbbbbb/);
});

test('a preview that does not pass stops the run before the page opens', async () => {
  const { result, opened } = await run([statusOf()], { commits: { [B]: needsPreview(never) },
    previewRunner: async () => ({ status: 'fail', failureCode: 'handler_runtime_error' }) });
  assert.equal(result.ok, false);
  assert.match(describeResult(result), /^cynap-activate: handler_runtime_error: /);
  assert.deepEqual(opened, []);
  const unfinished = await run([statusOf()], { commits: { [B]: needsPreview(never) },
    previewRunner: async () => ({ status: 'preview_running', attemptId: 'x' }) });
  assert.match(describeResult(unfinished.result), /^cynap-activate: preview_not_passed: /);
});

test('a second preview refusal after a pass, and any other refusal, stop the run before the page opens', async () => {
  await assert.rejects(run([statusOf()], { commits: { [B]: needsPreview(never) } }),
    /preview gate still requires a preview for the same commit b+ after a pass/);
  const { result, opened } = await run([statusOf()], { commits: { [B]: { ok: false, code: 'schema_no_op', message: 'x' } } });
  assert.deepEqual([result.ok, result.code, result.commit_sha, opened.length], [false, 'schema_no_op', B, 0]);
});

test('a rerun: already live, live under a later commit, live under a grant that stopped later', async () => {
  for (const status of [bothLive(), statusOf({ pending: [], live: C, recent: [activated(C), activated(B)] }),
    statusOf({ pending: [C], live: B, recent: [activated(B)], activation_grant: grant('stopped', { cursor: 2, shas: [A, B, C] }) })]) {
    const { result, opened, reads } = await run([status]);
    assert.match(describeResult(result), /^already live: commit bbbbbbb/);
    assert.deepEqual([opened, reads], [[], ['workspace_status']]);
  }
});

test('a rerun while a longer grant runs follows it, and ends when the asked commit is live', async () => {
  const longer = (cursor) => grant('running', { cursor, shas: [A, B, C], total: 3 });
  const { result, opened, reads } = await run([statusOf({ activating: A, activation_grant: longer(0) }),
    statusOf({ pending: [C], live: B, activating: C, activation_grant: longer(2) })]);
  assert.deepEqual([result.ok, result.already_live], [true, false]);
  assert.deepEqual([opened, new Set(reads).size], [[], 1]);
});

test('a grant that ended before the start is printed once and does not end the run', async () => {
  const old = statusOf({ activation_grant: grant('stopped', { cursor: 1, stopped_reason: 'chain_drift' }) });
  const { result, opened, lines } = await run([old, old, old, statusOf({ activation_grant: grant('running', { id: G2 }) }), bothLive()]);
  assert.equal(result.ok, true);
  assert.deepEqual(opened, [LINK]);
  assert.deepEqual(lines.filter((line) => /an earlier approval stopped/.test(line)),
    ['an earlier approval stopped at commit 2 of 2 (chain_drift). Retry it on Changes, or approve again.']);
});

test('a grant that starts and ends between two reads ends the run with its reason', async () => {
  for (const [status, reason] of [['stopped', 'step_failed'], ['expired', null]]) {
    const { result } = await run([statusOf(), statusOf(), statusOf(),
      statusOf({ activation_grant: grant(status, { cursor: 1, stopped_reason: reason }) })]);
    assert.equal(result.code, `activation_${status}`);
    assert.deepEqual([result.at_commit, result.remaining, result.changes_url], [2, [B], LINK]);
    assert.ok(describeResult(result).startsWith(
      `cynap-activate: activation_${status}: ${status} at commit 2 of 2${reason ? ` (${reason})` : ''}; still pending: bbbbbbb\n`));
  }
});

test('a grant that stopped on a later commit, read beside an older chain, never reports the asked commit as stopped', async () => {
  const later = grant('stopped', { cursor: 2, shas: [A, B, C], total: 3, stopped_reason: 'step_failed' });
  const { result } = await run([statusOf(), statusOf(), statusOf({ activation_grant: later }), statusOf({ pending: [C], live: B, activation_grant: later })]);
  assert.equal(result.ok, true);
});

test('a frozen chain is said once and waited out', async () => {
  const frozen = { ...statusOf({ activating: A, activation_grant: grant('running') }), frozen: { reason: 'activation_incomplete' } };
  const { result, lines } = await run([frozen, frozen, frozen, bothLive()]);
  assert.equal(result.ok, true);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^the chain is frozen; still waiting\. next: read-only diagnosis/);
});

test('an outdated plugin never reads as a discarded commit', async () => {
  const outdated = { ok: false, code: 'plugin_outdated' };
  const { result } = await run([statusOf({ pending: [] }), outdated, bothLive()], { stat: { [B]: outdated } });
  assert.equal(result.ok, true);
});

test('a live commit whose website chat is not on prints it, and --json carries it', async () => {
  const off = { channel: 'webchat', bot_slug: 'site-chat', state: 'not_set_up', reason: 'setup_interrupted', remedy: 'Commit the binding again with any byte changed.' };
  const mail = { channel: 'email', bot_slug: 'front-desk', state: 'on', reason: null, remedy: null };
  const { result } = await run([statusOf(), statusOf(), { ...bothLive(), channels: [off, mail] }]);
  assert.deepEqual([result.ok, result.channels], [true, [off, mail]]);
  assert.match(describeResult(result),
    /^live: commit b+[\s\S]*\nwebsite chat site-chat: not set up \(setup_interrupted\)\n {2}next: Commit the binding again with any byte changed\.\n$/);
  assert.doesNotMatch(describeResult({ ...result, channels: [mail] }), /mailbox|website chat/);
  assert.match(describeResult({ ...result, channels: null }), /channels: could not be read/);
});

test('a free-text stop reason never prints', async () => {
  const { result } = await run([statusOf(), statusOf(), statusOf({ activation_grant: grant('stopped', { stopped_reason: 'Error: secret path /x' }) })]);
  assert.equal(result.code, 'activation_stopped');
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.match(describeResult(result), /next: \/cynap-status says why\./);
});

test('a shorter grant is followed, and the wait goes on for the asked commit', async () => {
  const shorter = (status, cursor) => grant(status, { shas: [A], total: 1, cursor });
  const { result, lines } = await run([statusOf(), statusOf(), statusOf({ activating: A, activation_grant: shorter('running', 0) }),
    statusOf({ pending: [B], live: A, activation_grant: shorter('completed', 1) }),
    statusOf({ pending: [B], live: A, activation_grant: grant('running', { id: G2, shas: [B], total: 1 }) }), bothLive()]);
  assert.equal(result.ok, true);
  assert.ok(lines.includes('an earlier approval is going live first: activating commit 1 of 1'));
});

test('a commit that left the chain: activated is success, anything else may have been discarded', async () => {
  const gone = statusOf({ pending: [] });
  assert.equal((await run([gone], { stat: { [B]: { ok: true, state: 'activated' } } })).result.ok, true);
  for (const view of [{ ok: true, state: 'orphaned' }, { ok: true, state: 'unchained' }, { ok: false, code: 'commit_unknown' }]) {
    const { result } = await run([gone], { stat: { [B]: view } });
    assert.match(describeResult(result), /^cynap-activate: commit_not_on_chain: this commit is not on the chain\. It may have been discarded, or have gone live more than 50 activations ago/);
  }
});

test('a server from before Admin approval: another seat than Owner gets the exact link and no page; a blocked first commit names its next action', async () => {
  const other = await run([statusOf({ head: { kind: 'owner_approval_required' } })]);
  assert.deepEqual([other.result.ok, other.result.code, other.result.changes_url, other.opened.length], [false, 'owner_seat_required', LINK, 0]);
  assert.ok(describeResult(other.result).includes(`next: ask an Owner to approve at ${LINK}`));
  const baseline = await run([statusOf({ head: { kind: 'baseline_required' } })]);
  assert.match(describeResult(baseline.result), /^not activated \(baseline_required\): the live files/);
});

// What an Admin's seat reads: the first commit answers `owner_approval_required` beside `can_approve`.
const asAdmin = (over = {}) => ({ ...statusOf({ head: { kind: 'owner_approval_required' }, ...over }), can_approve: true });
const ordinary = { ok: true, commit: { intent: 'change' }, owner_only_reasons: [] };
const needsOwner = (...reasons) => ({ ...ordinary, owner_only_reasons: reasons });

test('an Admin follows an ordinary batch exactly as an Owner does', async () => {
  const { result, opened, lines } = await run([asAdmin(), asAdmin(), asAdmin(),
    asAdmin({ activating: A, activation_grant: grant('running') }), bothLive()], { commits: { [A]: ordinary, [B]: ordinary } });
  assert.equal(result.ok, true);
  assert.deepEqual(opened, [LINK]);
  assert.deepEqual(lines, [`waiting for an Owner, an Admin or a person given Approve changes to approve on Changes:\n${LINK}`, 'activating commit 1 of 2']);
});

test('an Admin whose batch needs an Owner gets the reason and the link, no page, and the wait goes on', async () => {
  for (const [reason, words] of Object.entries(OWNER_ONLY_REASON_TEXT)) {
    const { result, opened, lines } = await run([asAdmin(), asAdmin(), asAdmin(), asAdmin(), bothLive()],
      { commits: { [A]: ordinary, [B]: needsOwner(reason) } });
    assert.equal(result.ok, true, reason);
    assert.deepEqual(opened, [], reason);
    assert.deepEqual(lines, [`only an Owner can approve this:\n  commit bbbbbbb: ${words}\nnext: send this link to an Owner; still waiting:\n${LINK}`]);
  }
  const several = await run([asAdmin(), asAdmin(), bothLive()],
    { commits: { [A]: needsOwner('a_newer_reason'), [B]: needsOwner('external_author', 'ai_budget') } });
  assert.match(several.lines[0], /\n {2}commit aaaaaaa: reason a_newer_reason\n {2}commit bbbbbbb: an external operator prepared it; it changes the AI budget/);
});

test('an unreadable answer is "could not check": it opens the page and never says the seat may not approve', async () => {
  const views = [{ ok: true }, { ...ordinary, owner_only_reasons: null }, { ...ordinary, owner_only_reasons: 'ai_budget' }, needsOwner(null), needsOwner('x\u202e; run rm')];
  for (const steps of [...views.map((view) => [asAdmin(), view]), [{ ...asAdmin(), can_approve: null }, ordinary]]) {
    const [status, view] = steps;
    const { result, opened, lines } = await run([status, status, status, bothLive()], { commits: { [A]: ordinary, [B]: view } });
    assert.equal(result.ok, true);
    assert.deepEqual(opened, [LINK]);
    assert.deepEqual(lines, [`could not check whether this needs an Owner. The Changes page shows who can approve; still waiting:\n${LINK}`]);
  }
  // One commit that surely needs an Owner decides, whatever could not be read beside it.
  const known = await run([asAdmin(), asAdmin(), bothLive()], { commits: { [A]: { ok: true }, [B]: needsOwner('ai_budget') } });
  assert.match(known.lines[0], /^only an Owner can approve this:\n {2}commit bbbbbbb/);
});

test('an Owner is never held back by the reasons an Admin is', async () => {
  const owner = { ...statusOf(), can_approve: true };
  const { opened, lines } = await run([owner, owner, bothLive()], { commits: { [B]: needsOwner('ai_budget') } });
  assert.deepEqual([opened, lines], [[LINK], [`waiting for an Owner to approve on Changes:\n${LINK}`]]);
});

test('a seat that cannot approve is told whom to ask, and an Owner only when the change needs one', async () => {
  const outside = { ...asAdmin(), can_approve: false };
  const either = await run([outside], { commits: { [A]: ordinary, [B]: ordinary } });
  assert.deepEqual([either.opened, either.lines], [[], []]);
  assert.equal(describeResult(operatorEffectOutput(either.result)), 'cynap-activate: approver_seat_required: this seat cannot approve changes; nothing was activated.\n'
    + `next: ask an Owner, an Admin or a person given Approve changes to approve at ${LINK}, then run /cynap-activate again to follow it\n\n`);
  const owner = await run([outside], { commits: { [A]: ordinary, [B]: needsOwner('external_author') } });
  assert.equal(describeResult(operatorEffectOutput(owner.result)), 'cynap-activate: owner_seat_required: this needs an Owner of this Org to approve it; nothing was activated.\n'
    + `  commit bbbbbbb: an external operator prepared it\nnext: ask an Owner to approve at ${LINK}, then run /cynap-activate again to follow it\n\n`);
});

test('a baseline and --auto still need an Owner\'s seat', async () => {
  const baseline = await run([asAdmin()], { commits: { [A]: { ...needsOwner('unclassified'), commit: { intent: 'baseline' } } } });
  assert.deepEqual([baseline.result.code, baseline.result.owner_only, baseline.opened], ['owner_seat_required', undefined, []]);
  const auto = await run([asAdmin()], { auto: true, commits: { [A]: ordinary, [B]: ordinary }, acceptFn: async () => assert.fail('not an Owner') });
  assert.equal(auto.result.code, 'owner_seat_required');
});

test('a new preview during an Admin\'s wait does not end in "only an Owner can approve"', async () => {
  const needs = asAdmin({ head: { kind: 'handler_preview_required' } });
  const { lines, opened } = await run([asAdmin(), asAdmin(), needs, asAdmin(), asAdmin(), bothLive()], { commits: { [A]: ordinary, [B]: ordinary } });
  assert.deepEqual(lines.slice(1), ['commit aaaaaaa needs a new preview; running it']);
  assert.deepEqual(opened, [LINK]);
});

test('an Admin who becomes an Owner during the wait gets the page; a seat that lost approval is told so', async () => {
  const owner = { ...statusOf(), can_approve: true };
  const raised = await run([asAdmin(), asAdmin(), owner, owner, bothLive()], { commits: { [A]: ordinary, [B]: needsOwner('ai_budget') } });
  assert.deepEqual([raised.opened, raised.lines.at(-1)], [[LINK], `waiting for an Owner to approve on Changes:\n${LINK}`]);
  const lost = { ...asAdmin(), can_approve: false };
  const lowered = await run([owner, owner, lost, lost, bothLive()], { commits: { [A]: ordinary, [B]: ordinary } });
  assert.deepEqual(lowered.lines.slice(1), ['this seat can no longer approve; an Owner, an Admin or a person given Approve changes still can on Changes; still waiting']);
});

test('a first commit that goes live by itself opens no page; the page opens for the rest', async () => {
  const alone = statusOf({ head: { kind: 'auto_activates' } });
  const { opened, lines, result } = await run([alone, alone, statusOf({ activating: A }), statusOf({ pending: [B], live: A }), bothLive()]);
  assert.equal(result.ok, true);
  assert.deepEqual(opened, [LINK]);
  assert.match(lines[0], /commit aaaaaaa is going live first/);
  assert.equal(lines.length, 2);
});

const NOTE = 'This goes live with the next operator note. While an approved Request is being delivered, it waits.';
const noteFirst = (over = {}) => statusOf({ head: { kind: 'auto_activates', message: NOTE }, ...over });

test('a note that stays first ends the run with its message, both ways out and the link', async () => {
  const { opened, result, lines, waits } = await run([noteFirst()]);
  assert.deepEqual(result, { ok: false, code: 'note_waiting', commit_sha: B, first_commit: A, message: NOTE, changes_url: LINK });
  assert.equal(waits.reduce((sum, ms) => sum + ms, 0), client.NOTE_STILL_MS);
  assert.equal(lines.length, 1);
  assert.deepEqual(opened, []);
  const said = describeResult(result);
  assert.ok(said.includes(NOTE));
  assert.match(said, /push one more operator note; while an approved Request is still being delivered \(up to about 70 minutes\), push it after that/);
  assert.ok(said.includes(`or an Owner approves commit bbbbbbb on Changes: ${LINK}`), said);
});

test('a waiting note that was itself named offers no approval', async () => {
  const status = noteFirst({ pending: [B] });
  status.pending[0].waiting = { stop: 'needs_no_approval' };
  const { result } = await run([status]);
  assert.deepEqual([result.code, 'changes_url' in result], ['note_waiting', false]);
  assert.doesNotMatch(describeResult(result), /Owner approves/);
});

test('a note that moves is waited for as before, and each new first note starts its own wait', async () => {
  const almost = Array.from({ length: 20 }, () => noteFirst());
  const next = Array.from({ length: 20 }, () => noteFirst({ pending: [B], live: A }));
  const { result, lines } = await run([...almost, noteFirst({ activating: A }), ...next, bothLive()]);
  assert.equal(result.ok, true);
  assert.match(lines[0], /commit aaaaaaa is going live first/);
  const running = Array.from({ length: 60 }, () => noteFirst({ activation_grant: grant('running', { shas: [C], total: 1 }) }));
  assert.equal((await run([noteFirst(), ...running, bothLive()])).result.ok, true);
});

test('a Request-bound commit answers with its Request\'s own link and opens nothing', async () => {
  const stat = { [A]: { ok: true, commit: { request_id: 'req-1' } } };
  const of = (state) => run([statusOf()], { stat, requests: { 'req-1': { request: { id: 'req-1', state, proposal_ref: C } } } });
  const { result, opened } = await of('proposed');
  assert.deepEqual([result.code, result.commit_sha, result.changes_url, opened.length],
    ['request_owner_consent_required', C, `https://cynap.ai/cynap-e2e/changes?through=${C}`, 0]);
  assert.equal((await of('delivered')).result.code, 'request_not_proposed');
});

test('every absence of the proxy is waited out, while waiting for the click and while following', async () => {
  for (const absence of [dropped('ECONNREFUSED'), dropped('UND_ERR_SOCKET'), RECONNECTING, http(502, null), http(503, null), http(504, null), http(429, null), LOGIN_TIMED_OUT]) {
    const { result, lines, opened } = await run([absence, statusOf(), absence, statusOf(), absence, absence, absence,
      statusOf({ activation_grant: grant('running') }), absence, bothLive()]);
    assert.equal(result.ok, true);
    assert.equal(opened.length, 1);
    // Said once per absence, not once per failed read.
    const told = lines.filter((line) => /still waiting/.test(line));
    assert.equal(told.length, 4, told.join('\n'));
    assert.match(told[0], /\/cynap-connect/);
  }
});

test('an absence during the previews is waited out, and the commit is asked again', async () => {
  let starts = 0;
  const { result } = await run([statusOf(), statusOf(), bothLive()], { commits: { [B]: needsPreview(() => starts === 3) },
    previewRunner: async () => {
      starts += 1;
      if (starts === 1) throw dropped('ECONNREFUSED');
      if (starts === 2) throw Object.assign(new Error('x'), { code: 'operator_authorization_pending' });
      return { status: 'pass' };
    } });
  assert.deepEqual([result.ok, starts], [true, 3]);
});

test('signed out: says once to reconnect, and makes no real call until the session changed', async () => {
  let probes = 0;
  const { result, lines, reads } = await run([statusOf(), statusOf(), SIGNED_OUT, bothLive()],
    { probeHealth: async () => { probes += 1; return { ok: true, pid: 1, credExpiresAt: probes < 40 ? 'old' : 'new' }; } });
  assert.equal(result.ok, true);
  assert.equal(probes, 40);
  assert.equal(reads.filter((name) => name === 'workspace_status').length, 4);
  assert.equal(lines.filter((line) => /the operator session ended/.test(line)).length, 1);
});

test('signed out with no visible new session, a real call is still made after fifteen minutes', async () => {
  const { result, waits } = await run([statusOf(), statusOf(), SIGNED_OUT, bothLive()]);
  assert.equal(result.ok, true);
  assert.ok(waits.reduce((sum, ms) => sum + ms, 0) >= SIGNED_OUT_RETRY_MS);
});

test('any other error ends the run', async () => {
  await assert.rejects(run([http(400, null)]), /HTTP 400/);
  await assert.rejects(run([http(500, null)]), /HTTP 500/);
  await assert.rejects(run([http(200, { error: { code: -32603, message: 'boom' } })]), /boom/);
  assert.equal(proxyAbsence(new Error('boom')), null);
});

test('a failed read that ends a long wait gives its reason, and says the approval is unaffected and what to run', async () => {
  const again = `An approval on the Changes page is not affected.\nnext: run the same command again: /cynap-activate ${B}\n`;
  for (const [step, first] of [[http(500, null), /^cynap-activate: read_failed: MCP workspace_status HTTP 500$/m],
    [{ ok: false, code: 'tool_error', message: 'store\u202e read\n timed out' }, /^cynap-activate: tool_error: store {1,2}read {1,2}timed out$/m],
    [dropped('CERT_HAS_EXPIRED'), /fetch failed \(CERT_HAS_EXPIRED\)$/m]]) {
    const { result } = await run([statusOf(), statusOf(), statusOf(), step]);
    assert.equal(result.ok, false);
    assert.match(describeResult(result), first);
    assert.ok(describeResult(result).endsWith(again));
  }
});

test('a failed read of a commit off the chain keeps its own code', async () => {
  const { result } = await run([statusOf({ pending: [] })], { stat: { [B]: { ok: false, code: 'commit_unavailable', message: 'object read failed' } } });
  assert.equal(describeResult(result), `cynap-activate: commit_unavailable: object read failed\nnext: run the same command again: /cynap-activate ${B}\n`);
});

test('a commit that already started when its approval ended is finished, and only then does the end count', async () => {
  const head = { pending: [B], live: A, activating: B, activation_grant: grant('expired', { cursor: 1 }) };
  const inPhase = (phase) => ({ ...statusOf(head), head_state: { activating: B, phase } });
  const done = await run([statusOf(), statusOf(), inPhase('materialized'), inPhase('finalized'), bothLive()]);
  assert.equal(done.result.ok, true);
  assert.deepEqual(done.lines.slice(1), ['the approval ended, but commit 2 of 2 had already started; finishing it']);
  const settled = statusOf({ ...head, activating: null });
  assert.equal((await run([statusOf(), statusOf(), inPhase('effect_intent'), settled])).result.code, 'activation_expired');
  assert.equal((await run([statusOf(), statusOf(), inPhase('claimed')])).result.code, 'activation_expired');
  // Ended before the run started: finished first, then printed once, then a new approval is asked for.
  const rerun = await run([inPhase('materialized'), settled, settled, settled, bothLive()]);
  assert.equal(rerun.result.ok, true);
  assert.equal(rerun.lines.filter((line) => /an earlier approval expired/.test(line)).length, 1);
  assert.deepEqual(rerun.opened, [LINK]);
});

test('an ended approval never lists a commit that already left the chain as pending', async () => {
  // The chain moved first: A is live while the grant's cursor still stands at it.
  const { result } = await run([statusOf(), statusOf(), statusOf({ pending: [B], live: A, activation_grant: grant('expired', { cursor: 0 }) })]);
  assert.deepEqual([result.code, result.at_commit, result.total, result.remaining], ['activation_expired', 2, 2, [B]]);
});

test('a first commit that now needs an Owner says so, not that something else comes first', async () => {
  const owner = statusOf({ head: { kind: 'owner_approval_required' } });
  const { lines } = await run([statusOf(), statusOf(), owner, owner, bothLive()]);
  assert.deepEqual(lines.slice(1), ['only an Owner can approve this on Changes; still waiting']);
});

test('an approval for fewer commits: the rest is previewed again and its link printed again, in no second tab', async () => {
  const shorter = (status, cursor) => grant(status, { shas: [A], total: 1, cursor });
  const rest = statusOf({ pending: [B], live: A, activation_grant: shorter('completed', 1) });
  let [stale, previews] = [false, 0];
  const { result, lines, opened } = await run([statusOf(), statusOf(), statusOf({ activating: A, activation_grant: shorter('running', 0) }),
    () => { stale = previews === 0; return http(200, { result: { structuredContent: rest } }); }, rest, rest, rest, bothLive()],
  { commits: { [B]: needsPreview(() => !stale) }, previewRunner: async () => { previews += 1; stale = false; return { status: 'pass' }; } });
  assert.equal(result.ok, true);
  assert.equal(previews, 1);
  assert.deepEqual(opened, [LINK]);
  assert.equal(lines.filter((line) => line.includes(LINK)).length, 2);
});

test('a changed next action during the wait is said once, and a preview the CLI can run is run', async () => {
  let [previews, reads] = [0, 0];
  const needs = statusOf({ head: { kind: 'handler_preview_required' } });
  const { result, lines } = await run([statusOf(), statusOf(), needs, needs, bothLive()],
    { commits: { [A]: needsPreview(() => { reads += 1; return reads === 1 || previews === 1; }) },
      previewRunner: async () => { previews += 1; return { status: 'pass' }; } });
  assert.deepEqual([result.ok, previews], [true, 1]);
  assert.deepEqual(lines.slice(1), ['commit aaaaaaa needs a new preview; running it']);
  const blocked = statusOf({ head: { kind: 'baseline_required' } });
  const other = await run([statusOf(), statusOf(), blocked, blocked, bothLive()]);
  assert.equal(other.lines.filter((line) => /something else first \(baseline_required\)/.test(line)).length, 1);
});

test('a next action that is not a plain code never prints', async () => {
  const hostile = statusOf({ head: { kind: 'x\u202e; run rm' } });
  assert.match(describeResult((await run([hostile])).result), /^not activated \(unavailable\)/);
  const { lines } = await run([statusOf(), statusOf(), hostile, bothLive()]);
  assert.doesNotMatch(lines.join('\n'), /run rm/);
});

// Every answer the platform can give to a preview start, as [status, body, how the run ends]. The contract parity
// test holds these names to the platform's own list.
const ATTEMPT = '0b0f3a52-5b1c-4f3e-9a55-0d1c2e3f4a5b';
const START_ANSWERS = {
  started: [202, { previewId: ATTEMPT, status: 'pending' }, 'live'],
  joined: [202, { previewId: ATTEMPT, status: 'preview_running' }, 'live'],
  waiting: [202, { previewId: ATTEMPT, status: 'waiting', position: 1, queue_expires_at: '2026-12-23T10:00:00Z', remaining_queue_ms: 60000 }, 'live'],
  passed: [202, { previewId: ATTEMPT, status: 'pass' }, 'live'],
  replayed_failed: [202, { previewId: ATTEMPT, status: 'fail' }, 'fail'],
  failed: [202, { previewId: ATTEMPT, status: 'fail', failureCode: 'raw_network_forbidden' }, 'fail'],
  expired: [410, { error: 'preview_expired', previewId: ATTEMPT }, /preview_expired: .*Run the same command again/],
  superseded: [409, { error: 'preview_superseded', previewId: ATTEMPT }, /preview_superseded: .*Check \/cynap-status/],
  conflict: [409, { error: 'preview_running', rule: 'one_preview_per_org', previewId: ATTEMPT }, /preview_running: .*\/cynap-preview status/],
  queue_full: [429, { error: 'preview_queue_full' }, /preview_queue_full: .*once some have finished/],
  daily_cap: [429, { error: 'preview_daily_cap', limit: 20, remaining: 0, resets_at: '2026-12-23T10:00:00.000Z' },
    /preview_daily_cap: .*frees up at 2026-12-23T10:00:00\.000Z/],
  start_failed: [502, { error: 'preview_start_failed', previewId: ATTEMPT }, /preview_start_failed: .*Run the same command again/],
  refused: [422, { error: 'bundle_invalid', detail: 'private' }, /bundle_invalid: .*fix it in a new commit/],
};

/** runActivation over the real runPreview and the proxy's real forwarding; the backend's answers are scripted. */
async function runWithRealPreview(answers) {
  let starts = 0;
  let passed = false;
  const upstream = async (_url, { method }) => {
    if (method === 'GET') {
      passed = answers.at(-1)[1].status !== 'fail';
      return http(200, { previewId: ATTEMPT, status: passed ? 'pass' : 'fail' });
    }
    const [status, body] = answers[Math.min(starts, answers.length - 1)];
    starts += 1;
    return http(status, body);
  };
  const proxy = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const { status, body } = await forwardPreviewRequest({ method, previewId: method === 'GET' ? String(url).split('/').at(-1) : undefined,
      input: init.body ? JSON.parse(init.body) : undefined, orgSlug: 'cynap-e2e', mcpHost: 'https://staging.mcp.cynap.ai',
      tokenManager: { getToken: async () => 't' }, fetchImpl: async (...args) => {
        const answer = await upstream(...args);
        return { ...answer, json: async () => answer.json().then((body) => body ?? Promise.reject(new SyntaxError('not JSON'))) };
      } });
    return http(status, body);
  };
  const out = await run([statusOf(), statusOf(), bothLive()], { commits: { [B]: needsPreview(() => passed) },
    previewRunner: (options) => runPreview({ ...options, fetchImpl: proxy, wait: async () => {}, nonceOverride: 'n' }) });
  return { ...out, starts };
}

test('with the real preview: every answer to a start ends in its verdict, or in its own code and a next step', async () => {
  for (const [name, [status, body, end]] of Object.entries(START_ANSWERS)) {
    const { result, starts, lines } = await runWithRealPreview([[status, body]]);
    assert.equal(starts, 1, `${name} starts one preview`);
    assert.ok(!lines.some((line) => /not answering/.test(line)), name);
    if (end === 'live') assert.equal(result.ok, true, name);
    else if (end === 'fail') assert.equal(result.status, 'fail', name);
    else assert.match(describeResult(result), end, name);
    assert.doesNotMatch(describeResult(result), /private/);
  }
});

test('with the real preview: closed admission ends the run, and an answer with no name is waited out', async () => {
  const closed = await runWithRealPreview([[503, { error: 'preview_unavailable' }]]);
  assert.match(describeResult(closed.result), /preview admission is not open/);
  const waited = [[502, null], [429, { message: 'Too Many Requests' }], [502, { error: 'fetch failed' }], [503, { error: 'auth_dependency_unavailable' }]];
  const { result, starts } = await runWithRealPreview([...waited, START_ANSWERS.started]);
  assert.deepEqual([result.ok, starts], [true, waited.length + 1]);
});

// The browser is a stub on PATH, so a regression here can never open a real one.
test('CYNAP_OPERATOR_NO_BROWSER=1 in the command\'s own environment opens nothing, and the link still prints', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cynap-no-browser-'));
  const seen = join(dir, 'opened');
  const before = { PATH: process.env.PATH, CYNAP_OPERATOR_NO_BROWSER: process.env.CYNAP_OPERATOR_NO_BROWSER };
  try {
    for (const name of ['open', 'xdg-open']) {
      writeFileSync(join(dir, name), `#!/bin/sh\necho "$1" >> '${seen}'\n`);
      chmodSync(join(dir, name), 0o755);
    }
    process.env.PATH = dir;
    process.env.CYNAP_OPERATOR_NO_BROWSER = '1';
    const steps = [statusOf(), statusOf(), bothLive()];
    assert.ok((await run(steps, { open: undefined })).lines.some((line) => line.includes(LINK)));
    process.env.CYNAP_OPERATOR_NO_BROWSER = '0';
    await run(steps, { open: undefined });
    for (let i = 0; i < 100 && !existsSync(seen); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(readFileSync(seen, 'utf8'), `${LINK}\n`);
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('plugin_outdated ends a first read, and is waited out once the wait has begun', async () => {
  const outdated = { ok: false, code: 'plugin_outdated' };
  assert.equal((await run([outdated])).result.code, 'plugin_outdated');
  assert.match(describeResult({ ...outdated, installed: '0.19.1', minimum: '0.19.362' }), /^cynap-activate: plugin outdated: installed 0\.19\.1, server requires ≥ 0\.19\.362\. Update: \/reload-plugins/);
  const { result, lines } = await run([statusOf(), statusOf(), outdated, outdated, bothLive()]);
  assert.equal(result.ok, true);
  assert.equal(lines.filter((line) => /updating itself/.test(line)).length, 1);
});

test('no time limit: every 5 seconds for ten minutes, then every 15', async () => {
  const { result, waits } = await run([...Array.from({ length: 1000 }, () => statusOf()), bothLive()]);
  assert.equal(result.ok, true);
  assert.equal(waits.filter((ms) => ms === 5000).length, SLOW_AFTER_MS / 5000);
  assert.equal(waits.at(-1), 15_000);
});

test('a server that names no shas: the wait still ends when the commit is live', async () => {
  const { shas: _shas, ...older } = grant('stopped');
  const { result, opened } = await run([statusOf({ activation_grant: older }), statusOf({ activation_grant: older }),
    statusOf({ activation_grant: { ...older, status: 'running' } }), bothLive()]);
  assert.deepEqual([result.ok, opened.length], [true, 1]);
});

const accepting = (over = {}) => async () => ({ ok: true, activation_grant_id: G1, shas: [A, B], ...over });

test('--auto: the same previews and wait after the automatic acceptance, and never a page', async () => {
  const { result, opened } = await run([statusOf(), statusOf(), statusOf({ activation_grant: grant('running') }), bothLive()],
    { auto: true, acceptFn: accepting() });
  assert.deepEqual([result.ok, opened], [true, []]);
  const refused = await run([statusOf()], { auto: true, acceptFn: async () => ({ ok: false, code: 'automatic_grant_refused', failureCode: 'not_owner' }) });
  assert.deepEqual([refused.result.code, refused.result.changes_url], ['automatic_grant_refused', LINK]);
});

test('--auto: a prefix the server ended early is reported as stopped, never live', async () => {
  const short = grant('completed', { shas: [A], total: 1, cursor: 1 });
  const { result } = await run([statusOf(), statusOf(), statusOf({ pending: [B], live: A, activation_grant: short })],
    { auto: true, acceptFn: accepting({ shas: [A], stopped: { sha: B, reason: 'preview_required' } }) });
  assert.deepEqual([result.code, result.reason, result.remaining], ['activation_stopped', 'preview_required', [B]]);
  assert.match(describeResult(result), /stopped at commit 2 of 2 \(preview_required\)/);
});

test('--auto: an acceptance whose answer was lost is found on the chain, not sent twice', async () => {
  let sent = 0;
  const { result } = await run([statusOf(), statusOf(), statusOf({ activation_grant: grant('running') }), bothLive()],
    { auto: true, acceptFn: async () => { sent += 1; throw dropped('ECONNRESET'); } });
  assert.deepEqual([result.ok, sent], [true, 1]);
});

test('a stop on a live file edited by hand hands off and never advises a Retry', () => {
  const ended = { code: 'activation_stopped', at_commit: 1, total: 1 };
  const result = (reason) => describeResult({ ok: false, ...ended, reason, remaining: [B], commit_sha: B });
  assert.match(result('needs_baseline'), /hand off to platform on-call/);
  assert.doesNotMatch(result('needs_baseline'), /Retry on Changes/);
  assert.match(result('step_failed'), /Retry on Changes/);
  assert.match(describeEvent({ state: 'ended_before', ...ended, reason: 'needs_baseline' }), /hand off to platform on-call/);
  assert.match(describeEvent({ state: 'ended_before', ...ended, reason: 'step_failed' }), /Retry it on Changes/);
});
