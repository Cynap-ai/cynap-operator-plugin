// /cynap-activate: every Org activates through the Owner's grant on the Changes page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseActivateArgs, readActivationAction, readPendingChain, runActivationFlow, runGrantActivation, runGrantChain,
  waitForGrantActivation,
} from '../bin/cynap-activate.mjs';
import { requestAutomaticGrant } from '../bin/operator-proxy.mjs';

const SHA = 'c'.repeat(64);
const URL = 'https://cynap.ai/cynap-e2e/changes';
const statusFetch = (statuses) => {
  const queue = [...statuses];
  return async () => {
    const status = queue.length > 1 ? queue.shift() : queue[0];
    return { ok: true, json: async () => ({ result: { content: [{ type: 'text', text: JSON.stringify(status) }] } }) };
  };
};

test('parseActivateArgs accepts --auto once', () => {
  assert.equal(parseActivateArgs([SHA, '--auto']).auto, true);
  assert.throws(() => parseActivateArgs([SHA, '--auto', '--auto']), /Usage/);
});

test('readActivationAction reads the selected commit and the Changes link', async () => {
  const fetchImpl = statusFetch([{ ok: true, org_slug: 'cynap-e2e', activation_entrance: 'grant', changes_url: URL,
    pending: [{ commit_sha: SHA, next_action: { kind: 'step_up_and_activate' } }] }]);
  assert.deepEqual(await readActivationAction({ slug: 'cynap-e2e', commitSha: SHA, fetchImpl }),
    { orgSlug: 'cynap-e2e', nextAction: { kind: 'step_up_and_activate' }, changesUrl: URL });
});

test('an activatable commit goes to the grant, with --auto and the Changes link', async () => {
  const calls = [];
  const result = await runActivationFlow({ slug: 'cynap-e2e', commitSha: SHA, auto: true,
    statusReader: async () => ({ orgSlug: 'cynap-e2e', nextAction: { kind: 'step_up_and_activate' }, changesUrl: URL }),
    grantFn: async (args) => { calls.push(args); return { ok: true, state: 'activated' }; } });
  assert.deepEqual(result, { ok: true, state: 'activated' });
  assert.equal(calls[0].auto, true);
  assert.equal(calls[0].changesUrl, URL);
});

test('baseline_required is reported as the next action, never activated', async () => {
  const result = await runActivationFlow({ slug: 'cynap-e2e', commitSha: SHA,
    statusReader: async () => ({ orgSlug: 'cynap-e2e', nextAction: { kind: 'baseline_required' }, changesUrl: URL }),
    grantFn: async () => assert.fail('a baseline_required commit must not open a grant') });
  assert.deepEqual(result, { next_action: { kind: 'baseline_required' }, state: 'baseline_required' });
});

test('--auto names the next action it cannot act on', async () => {
  const refuse = (nextAction) => runActivationFlow({ slug: 'cynap-e2e', commitSha: SHA, auto: true,
    statusReader: async () => ({ orgSlug: 'cynap-e2e', nextAction, changesUrl: URL }),
    grantFn: async () => assert.fail('no grant for this next action') });
  await assert.rejects(refuse({ kind: 'baseline_required' }), /next action is baseline_required/);
  await assert.rejects(refuse(null), /already activating/);
});

// The chain as the server reports it: `chain` oldest first, `pending` newest first.
const OLD = 'a'.repeat(64);
const chainStatus = (headAction) => ({ ok: true, org_slug: 'cynap-e2e', activation_entrance: 'grant', changes_url: URL,
  chain: [{ sha: OLD, position: 0 }, { sha: SHA, position: 1 }],
  pending: [{ commit_sha: SHA, next_action: { kind: 'blocked_by_chain', next_commit_sha: OLD, position: 1 } },
    { commit_sha: OLD, next_action: headAction }] });
const chainReaderFor = (headAction) => ({ slug }) => readPendingChain({ slug, fetchImpl: statusFetch([chainStatus(headAction)]) });

test('--auto on a tip blocked by the chain makes one grant covering both pending commits, in order', async () => {
  const accepts = [];
  const follows = [];
  const result = await runActivationFlow({ slug: 'cynap-e2e', commitSha: SHA, auto: true,
    statusReader: (args) => readActivationAction({ ...args, fetchImpl: statusFetch([chainStatus({ kind: 'step_up_and_activate' })]) }),
    grantFn: async () => assert.fail('a chain is not a single-commit grant'),
    grantChainFn: (args) => runGrantChain({ ...args, chainReader: chainReaderFor({ kind: 'step_up_and_activate' }),
      acceptFn: async (input) => { accepts.push(input); return { ok: true, activation_grant_id: 'g-1', shas: [OLD, SHA] }; },
      followGrantImpl: async (input) => { follows.push(input.activationGrantId); return { id: 'g-1', status: 'completed', cursor: 2, total: 2 }; } }) });
  assert.deepEqual(accepts, [{ slug: 'cynap-e2e', commitSha: SHA }]);
  assert.deepEqual(follows, ['g-1']);
  assert.deepEqual(result, { state: 'completed', through: SHA, activation_grant_id: 'g-1', members: [
    { sha: OLD, position: 0, outcome: 'activated' }, { sha: SHA, position: 1, outcome: 'activated' }] });
});

test('runGrantChain previews the oldest pending handler first and accepts nothing after a non-pass', async () => {
  const previews = [];
  const headAction = { kind: 'handler_preview_required', preview_requests: [{ method: 'POST', route: '/preview/execute',
    body: { orgSlug: 'cynap-e2e', automationId: 'a1', commitSha: OLD } }] };
  const result = await runGrantChain({ slug: 'cynap-e2e', throughSha: SHA, chainReader: chainReaderFor(headAction),
    previewRunner: async ({ commitSha }) => { previews.push(commitSha); return { status: 'fail' }; },
    acceptFn: async () => assert.fail('no acceptance after a failed preview') });
  assert.deepEqual(previews, [OLD]);
  assert.equal(result.status, 'fail');
});

test('runGrantChain reports a prefix the server ended early as stopped, with the rest still pending', async () => {
  const result = await runGrantChain({ slug: 'cynap-e2e', throughSha: SHA, chainReader: chainReaderFor({ kind: 'step_up_and_activate' }),
    acceptFn: async () => ({ ok: true, activation_grant_id: 'g-1', shas: [OLD], stopped: { sha: SHA, reason: 'preview_required' } }),
    followGrantImpl: async () => ({ id: 'g-1', status: 'completed', cursor: 1, total: 1 }) });
  assert.equal(result.state, 'stopped');
  assert.deepEqual(result.members.map((m) => m.outcome), ['activated', 'stopped']);
  assert.deepEqual(result.stopped, { at_position: 1, reason: 'preview_required', remaining: [SHA] });
});

test('runGrantChain returns a portal refusal with the Changes link and follows nothing', async () => {
  const result = await runGrantChain({ slug: 'cynap-e2e', throughSha: SHA, changesUrl: URL,
    chainReader: chainReaderFor({ kind: 'step_up_and_activate' }),
    acceptFn: async () => ({ ok: false, code: 'grant_prefix_empty' }), followGrantImpl: async () => assert.fail('nothing to follow') });
  assert.deepEqual(result, { ok: false, code: 'grant_prefix_empty', changes_url: URL });
});

test('without --auto the Owner activation request opens and is followed, never an automatic grant', async () => {
  const seen = [];
  const result = await runGrantActivation({ slug: 'cynap-e2e', commitSha: SHA, changesUrl: URL,
    onOpened: () => {}, onSlow: () => {}, onStep: () => {},
    acceptFn: async () => assert.fail('no automatic acceptance without --auto'),
    waitFn: async () => assert.fail('the owner flow follows its own request'),
    ownerFn: async (input) => { seen.push(input); return { ok: true, state: 'activated', commit_sha: SHA, activation_grant_id: 'g-1' }; } });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].slug, 'cynap-e2e');
  assert.equal(seen[0].throughSha, SHA);
  assert.equal(typeof seen[0].onOpened, 'function');
  assert.equal(result.state, 'activated');
  assert.equal(result.activation_grant_id, 'g-1');
});

test('--auto stops on a portal refusal and keeps the Changes link', async () => {
  const result = await runGrantActivation({ slug: 'cynap-e2e', commitSha: SHA, auto: true, changesUrl: URL,
    acceptFn: async () => ({ ok: false, code: 'automatic_grant_refused', reason: 'not_owner' }),
    waitFn: async () => assert.fail('must not wait after a refusal') });
  assert.deepEqual(result, { ok: false, code: 'automatic_grant_refused', reason: 'not_owner', changes_url: URL });
});

test('waitForGrantActivation waits while the commit is only pending, then settles once it moves', async () => {
  const pending = { ok: true, pending: [{ commit_sha: SHA, state: 'ready' }] };
  const running = { ok: true, head_state: { activating: SHA }, pending: [{ commit_sha: SHA, state: 'activating' }] };
  let waits = 0;
  const result = await waitForGrantActivation({ slug: 'cynap-e2e', commitSha: SHA, fetchImpl: statusFetch([pending, pending, running]),
    wait: async () => { waits += 1; }, settle: async () => ({ ok: true, state: 'activated' }) });
  assert.equal(waits, 2);
  assert.deepEqual(result, { ok: true, state: 'activated' });
});

test('waitForGrantActivation reports a bounded wait without guessing an outcome', async () => {
  const result = await waitForGrantActivation({ slug: 'cynap-e2e', commitSha: SHA, waitMs: 10, intervalMs: 5,
    fetchImpl: statusFetch([{ ok: true, pending: [{ commit_sha: SHA, state: 'ready' }] }]), wait: async () => {},
    settle: async () => assert.fail('nothing moved') });
  assert.deepEqual(result, { ok: false, code: 'grant_approval_pending', commit_sha: SHA });
});

test('requestAutomaticGrant posts the sha with a fresh acceptance id and relays the portal answer', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ activation_grant_id: 'g-1' }), { status: 200 }); };
  const result = await requestAutomaticGrant({ mintHost: 'https://cynap.ai', throughSha: SHA, pluginVersion: '1.0.0',
    getAuthHeaders: () => ({ Authorization: 'Bearer cli' }), fetchImpl, acceptanceRequestId: '22222222-2222-4222-8222-222222222222' });
  assert.equal(seen.url, 'https://cynap.ai/api/auth/operator-cli/activation-grant');
  assert.deepEqual(JSON.parse(seen.init.body), { through_sha: SHA, acceptance_request_id: '22222222-2222-4222-8222-222222222222' });
  assert.deepEqual(result, { status: 200, body: { activation_grant_id: 'g-1' } });
});

test('requestAutomaticGrant needs a credential and a full sha', async () => {
  await assert.rejects(requestAutomaticGrant({ mintHost: 'x', throughSha: 'abc', getAuthHeaders: () => ({}) }), /64-character/);
  await assert.rejects(requestAutomaticGrant({ mintHost: 'x', throughSha: SHA, getAuthHeaders: () => ({}) }), /cynap-connect/);
});
