// The CLI opens the Owner's activation request through the proxy, reads its status with short calls,
// survives a dropped loopback connection, and follows the accepted grant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveWorkingDir } from '../lib/connect.mjs';
import {
  callProxy, chainReport, followGrant, followOwnerActivation, openOwnerActivation, ProxyUnreachableError,
} from '../lib/activation-run-client.mjs';
import {
  describeActivateCrash, describeOpened, describeSlow, describeStep, parseActivateArgs, printChain, runOwnerActivation,
  runThroughFlow, safeChainReport,
} from '../bin/cynap-activate.mjs';
import { CONTROL_HEADER } from '../bin/operator-proxy.mjs';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);
const noWait = async () => {};

async function withNonce(run) {
  const home = process.env.HOME;
  const tmpHome = mkdtempSync(join(tmpdir(), 'activation-run-client-'));
  process.env.HOME = tmpHome;
  try {
    const dir = resolveWorkingDir('cynap-e2e');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.operator-control'), 'nonce\n');
    return await run();
  } finally {
    process.env.HOME = home;
    rmSync(tmpHome, { recursive: true, force: true });
  }
}

const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const dropped = (code) => new TypeError('fetch failed', { cause: { code } });

/** A scripted proxy: each call takes the next step; a step that is an Error is thrown. */
function scriptedProxy(steps) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    const step = steps.shift();
    if (step instanceof Error) throw step;
    return step;
  };
  return { fetchImpl, calls };
}

const REQUEST = '00000000-0000-4000-8000-0000000000aa';
const PAGE = `https://cynap.ai/cynap-e2e/changes?through=${C}&operator_request=${REQUEST}`;

test('opening a request survives a forced ECONNRESET and carries the nonce and the sha', async () => {
  await withNonce(async () => {
    const { fetchImpl, calls } = scriptedProxy([
      dropped('ECONNRESET'),
      reply(201, { request_id: REQUEST, url: PAGE, expires_at: '2026-12-18T10:15:00Z' }),
    ]);
    const opened = await openOwnerActivation({ slug: 'cynap-e2e', throughSha: C, fetchImpl, wait: noWait });
    assert.deepEqual(opened, { ok: true, request_id: REQUEST, url: PAGE, expires_at: '2026-12-18T10:15:00Z' });
    assert.deepEqual(calls.map((c) => [c.method, new URL(c.url).pathname]),
      [['POST', '/owner-activation'], ['POST', '/owner-activation']]);
    assert.deepEqual(JSON.parse(calls[1].body), { through_sha: C });
    assert.ok(calls.every((c) => c.headers[CONTROL_HEADER] === 'nonce'), 'the nonce rides every call');
  });
});

test('a non-Owner is refused with the plain Changes link', async () => {
  await withNonce(async () => {
    const { fetchImpl } = scriptedProxy([
      reply(403, { error: 'owner_seat_required', changes_url: 'https://cynap.ai/cynap-e2e/changes' })]);
    assert.deepEqual(await openOwnerActivation({ slug: 'cynap-e2e', throughSha: C, fetchImpl, wait: noWait }),
      { ok: false, code: 'owner_seat_required', changes_url: 'https://cynap.ai/cynap-e2e/changes' });
  });
});

test('following reads every 5 s until consumed, through a dropped connection and a rate limit', async () => {
  await withNonce(async () => {
    const waits = [];
    const { fetchImpl, calls } = scriptedProxy([
      reply(200, { status: 'pending', activation_grant_id: null }),
      dropped('UND_ERR_SOCKET'),
      reply(429, { error: 'rate_limited' }),
      reply(200, { status: 'consumed', activation_grant_id: 'g1' }),
    ]);
    const approved = await followOwnerActivation({ slug: 'cynap-e2e', requestId: REQUEST, fetchImpl,
      wait: async (ms) => { waits.push(ms); } });
    assert.deepEqual(approved, { ok: true, activation_grant_id: 'g1' });
    assert.ok(calls.every((c) => new URL(c.url).pathname === `/owner-activation/${REQUEST}`));
    assert.equal(waits.filter((ms) => ms === 5000).length, 2);
  });
});

test('a 5xx from the proxy or portal keeps the wait going; a 4xx refusal ends it', async () => {
  await withNonce(async () => {
    const { fetchImpl } = scriptedProxy([
      reply(502, { error: 'activation_failed' }),
      reply(503, { error: 'activation_unavailable' }),
      reply(200, { status: 'consumed', activation_grant_id: 'g1' }),
    ]);
    assert.deepEqual(await followOwnerActivation({ slug: 'cynap-e2e', requestId: REQUEST, fetchImpl, wait: noWait }),
      { ok: true, activation_grant_id: 'g1' });
    const refused = scriptedProxy([reply(404, { error: 'not_found' })]);
    assert.equal((await followOwnerActivation({ slug: 'cynap-e2e', requestId: REQUEST, fetchImpl: refused.fetchImpl,
      wait: noWait })).code, 'not_found');
  });
});

test('an expired or replaced request is operator_request_expired; a refused credential is operator_request_revoked', async () => {
  await withNonce(async () => {
    for (const status of ['expired', 'superseded']) {
      const { fetchImpl } = scriptedProxy([reply(200, { status })]);
      assert.equal((await followOwnerActivation({ slug: 'cynap-e2e', requestId: REQUEST, fetchImpl, wait: noWait })).code,
        'operator_request_expired');
    }
    const { fetchImpl } = scriptedProxy([reply(401, { error: 'unauthorized' })]);
    assert.equal((await followOwnerActivation({ slug: 'cynap-e2e', requestId: REQUEST, fetchImpl, wait: noWait })).code,
      'operator_request_revoked');
  });
});

test('fifteen minutes of pending ends operator_request_expired, with one factor hint after two minutes', async () => {
  await withNonce(async () => {
    let clock = 0;
    let hints = 0;
    const pending = Array.from({ length: 400 }, () => reply(200, { status: 'pending' }));
    const { fetchImpl, calls } = scriptedProxy(pending);
    const result = await followOwnerActivation({ slug: 'cynap-e2e', requestId: REQUEST, fetchImpl,
      wait: async (ms) => { clock += ms; }, now: () => clock, onSlow: () => { hints += 1; } });
    assert.equal(result.code, 'operator_request_expired');
    assert.equal(hints, 1);
    assert.equal(calls.length, 180, '12 reads a minute for 15 minutes');
  });
});

test('three retries exhausted is proxy_unreachable and the printed line carries error.cause.code', async () => {
  let calls = 0;
  const error = await callProxy(async () => { calls += 1; throw dropped('EPIPE'); }, { wait: noWait, requestId: REQUEST })
    .catch((e) => e);
  assert.equal(calls, 4, 'one call plus at most three retries');
  assert.ok(error instanceof ProxyUnreachableError);
  assert.equal(error.code, 'proxy_unreachable');
  assert.equal(error.causeCode, 'EPIPE');
  const line = describeActivateCrash(error);
  assert.match(line, /^cynap-activate: proxy_unreachable \(EPIPE\): /);
  assert.match(line, /the approval page still works on Changes/);
  assert.doesNotMatch(line, /failed/);
});

test('retries stay inside the ten-second window', async () => {
  let clock = 0;
  let calls = 0;
  const error = await callProxy(async () => { calls += 1; throw dropped('ECONNREFUSED'); },
    { wait: async (ms) => { clock += ms; }, now: () => clock + (calls > 1 ? 9000 : 0) }).catch((e) => e);
  assert.equal(error.code, 'proxy_unreachable');
  assert.ok(calls < 4, `the window ended retries early (calls=${calls})`);
});

test('a non-connection error is not retried', async () => {
  let calls = 0;
  await assert.rejects(callProxy(async () => { calls += 1; throw new Error('boom'); }, { wait: noWait }), /boom/);
  assert.equal(calls, 1);
});

test('parseActivateArgs: --through takes one sha and names the same activation', () => {
  assert.deepEqual(parseActivateArgs(['--through', C]), { commitSha: C, json: false, auto: false });
  assert.deepEqual(parseActivateArgs(['--json', '--through', C.toUpperCase()]), { commitSha: C, json: true, auto: false });
  for (const argv of [['--through', C, '--reconcile'], ['--through', C, '--auto'], ['--through'], ['--through', 'abc'], ['--through', C, A], ['--through', C, '--through', C]]) {
    assert.throws(() => parseActivateArgs(argv), /Usage: cynap-activate\.mjs/);
  }
});

const grantRead = (grant) => reply(200, { result: { structuredContent: { ok: true, activation_grant: grant } } });

test('followGrant prints one line per step and stops on a terminal status', async () => {
  const steps = [];
  const base = { id: 'g1', total: 3, run_deadline: new Date(Date.now() + 60_000).toISOString() };
  const { fetchImpl, calls } = scriptedProxy([
    grantRead({ ...base, status: 'running', cursor: 0 }),
    grantRead({ ...base, status: 'running', cursor: 0 }),
    grantRead({ ...base, status: 'running', cursor: 1 }),
    grantRead({ ...base, status: 'stopped', cursor: 1, stopped_reason: 'chain_drift' }),
  ]);
  const grant = await followGrant({ slug: 'cynap-e2e', activationGrantId: 'g1', fetchImpl, wait: noWait,
    onStep: (g) => steps.push(describeStep(g)) });
  assert.equal(grant.status, 'stopped');
  assert.deepEqual(steps, ['activating commit 1 of 3', 'activating commit 2 of 3', 'stopped at commit 2 of 3 (chain_drift)']);
  assert.deepEqual(JSON.parse(calls[0].body).params, { name: 'workspace_status', arguments: { activation_grant_id: 'g1' } });
});

test('followGrant: the wait cap derives from run_deadline', async () => {
  let clock = Date.parse('2026-11-19T10:00:00Z');
  const running = { id: 'g1', total: 2, status: 'running', cursor: 0, run_deadline: '2026-11-19T10:01:00Z' };
  const steps = Array.from({ length: 100 }, () => grantRead(running));
  const { fetchImpl, calls } = scriptedProxy(steps);
  const grant = await followGrant({ slug: 'cynap-e2e', activationGrantId: 'g1', fetchImpl,
    wait: async (ms) => { clock += ms; }, now: () => clock, pollMs: 10_000 });
  assert.equal(grant.waited_out, true);
  assert.equal(grant.status, 'running');
  // deadline + 60 s slack = 120 s of 10 s polls.
  assert.ok(calls.length >= 11 && calls.length <= 13, `calls=${calls.length}`);
});

test('chainReport: the --json shape for completed and stopped grants', () => {
  assert.deepEqual(chainReport({ through: C, members: [A, B, C], grant: { cursor: 3, status: 'completed' }, state: 'completed' }), {
    state: 'completed', through: C,
    members: [{ sha: A, position: 0, outcome: 'activated' }, { sha: B, position: 1, outcome: 'activated' },
      { sha: C, position: 2, outcome: 'activated' }],
  });
  assert.deepEqual(chainReport({ through: C, members: [A, B, C],
    grant: { cursor: 1, status: 'stopped', stopped_reason: 'chain_drift' }, state: 'stopped' }), {
    state: 'stopped', through: C,
    members: [{ sha: A, position: 0, outcome: 'activated' }, { sha: B, position: 1, outcome: 'stopped' },
      { sha: C, position: 2, outcome: 'pending' }],
    stopped: { at_position: 1, reason: 'chain_drift', remaining: [B, C] },
  });
});

test('runOwnerActivation: approved follows the exact grant over the pending range; refusals never follow', async () => {
  const followed = [];
  const opened = [];
  const chainReader = async () => ({ orgSlug: 'cynap-e2e', pending: [{ commit_sha: A }, { commit_sha: B }, { commit_sha: C }] });
  const accepted = await runOwnerActivation({ slug: 'cynap-e2e', throughSha: B, chainReader,
    openFn: async ({ throughSha }) => { assert.equal(throughSha, B); return { ok: true, request_id: REQUEST, url: PAGE }; },
    followFn: async ({ requestId }) => { assert.equal(requestId, REQUEST); return { ok: true, activation_grant_id: 'g1' }; },
    followGrantImpl: async ({ activationGrantId }) => { followed.push(activationGrantId); return { id: 'g1', status: 'completed', cursor: 2 }; },
    onOpened: (o) => opened.push(o.request_id) });
  assert.deepEqual(followed, ['g1']);
  assert.deepEqual(opened, [REQUEST]);
  assert.equal(accepted.state, 'completed');
  assert.deepEqual(accepted.members.map((m) => m.sha), [A, B]);
  assert.equal(accepted.activation_grant_id, 'g1');

  const neverFollow = async () => { throw new Error('must not follow a grant'); };
  assert.deepEqual(await runOwnerActivation({ slug: 'cynap-e2e', throughSha: C, members: [C], followGrantImpl: neverFollow,
    openFn: async () => ({ ok: false, code: 'owner_seat_required', changes_url: 'https://cynap.ai/cynap-e2e/changes' }),
    followFn: neverFollow }),
  { ok: false, code: 'owner_seat_required', changes_url: 'https://cynap.ai/cynap-e2e/changes', commit_sha: C });
  assert.deepEqual(await runOwnerActivation({ slug: 'cynap-e2e', throughSha: C, members: [C], followGrantImpl: neverFollow,
    openFn: async () => ({ ok: true, request_id: REQUEST, url: PAGE }),
    followFn: async () => ({ ok: false, code: 'operator_request_expired', request_id: REQUEST }) }),
  { ok: false, code: 'operator_request_expired', request_id: REQUEST, commit_sha: C });
});

test('runThroughFlow previews handler members in chain order and stops at the first non-pass', async () => {
  const preview = (sha) => ({ kind: 'handler_preview_required', preview_requests: [{ method: 'POST', route: '/preview/execute',
    body: { orgSlug: 'cynap-e2e', automationId: `h-${sha[0]}`, commitSha: sha } }] });
  const chainReader = async () => ({ orgSlug: 'cynap-e2e', pending: [
    { commit_sha: A, next_action: preview(A) }, { commit_sha: B, next_action: { kind: 'blocked_by_chain' } },
    { commit_sha: C, next_action: preview(C) }] });
  const previews = [];
  const failed = await runThroughFlow({ slug: 'cynap-e2e', throughSha: C, chainReader,
    previewRunner: async ({ automationId }) => { previews.push(automationId); return { status: automationId === 'h-c' ? 'fail' : 'pass' }; },
    ownerFn: async () => { throw new Error('approval must not open after a failed preview'); } });
  assert.deepEqual(previews, ['h-a', 'h-c']);
  assert.equal(failed.status, 'fail');

  let activated = null;
  await runThroughFlow({ slug: 'cynap-e2e', throughSha: B, chainReader,
    previewRunner: async () => ({ status: 'pass' }), ownerFn: async (args) => { activated = [args.throughSha, args.members]; return {}; } });
  assert.deepEqual(activated, [B, [A, B]]);
  await assert.rejects(runThroughFlow({ slug: 'cynap-e2e', throughSha: 'd'.repeat(64), chainReader }), /not pending/);
});

test('printChain: a stopped or expired grant exits non-zero; a free-text stop reason never prints', () => {
  const write = process.stdout.write;
  const lines = [];
  process.stdout.write = (chunk) => { lines.push(String(chunk)); return true; };
  const exitCode = process.exitCode;
  try {
    process.exitCode = undefined;
    printChain({ state: 'completed', through: C, members: [{ sha: C, position: 0, outcome: 'activated' }] }, false);
    assert.equal(process.exitCode, undefined);
    const stopped = safeChainReport({ state: 'stopped', through: C, members: [{ sha: C, position: 0, outcome: 'stopped' }],
      stopped: { at_position: 0, reason: 'Error: secret path /x', remaining: [C] } });
    printChain(stopped, true);
    assert.equal(process.exitCode, 1);
    assert.equal(JSON.parse(lines.at(-1)).stopped.reason, 'stopped');
  } finally {
    process.stdout.write = write;
    process.exitCode = exitCode;
  }
  assert.match(lines[0], /^completed: 1 of 1 commits through ccccccc activated/);
});

test('the open and slow lines name the authenticator and the Settings page', () => {
  assert.match(describeOpened(), /authenticator app \(waiting up to 15 minutes\)/);
  assert.equal(describeSlow(PAGE),
    `still waiting. If you have no authenticator app enrolled:\nnext: enrol TOTP at https://cynap.ai/cynap-e2e/settings/security, then approve at ${PAGE}\n`);
});
