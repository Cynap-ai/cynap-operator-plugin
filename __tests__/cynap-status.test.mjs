import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { formatStatus, parseStatusArgs, status } from '../bin/cynap-status.mjs';
import { writeStateAtomic } from '../lib/workspace-sync.mjs';

const SHA = 'a'.repeat(64);
const TIP = 'b'.repeat(64);

test('exact commit status distinguishes pending, failure, success and absent evidence', () => {
  const base = { ok: true, org: 'cynap-e2e', workspace: { root: '/w' }, proxies: [], commit: SHA };
  const platform = (over) => ({ ...base, platform: { accepted_tip: SHA, base_ref: { kind: 'digest', value: TIP }, chain: [], pending: [], ...over } });
  assert.match(formatStatus(platform({ chain: [{ sha: SHA }], pending: [{ commit_sha: SHA, state: 'pending_activation', next_action: { kind: 'owner_approval_required' } }] })), /activation a{64}: pending_activation/);
  assert.match(formatStatus(platform({ chain: [{ sha: SHA }], pending: [{ commit_sha: SHA, state: 'failed', failure_code: 'activation_failed' }] })), /activation a{64}: failed\n  failure: activation_failed/);
  assert.match(formatStatus(platform({ base_ref: { kind: 'commit', value: SHA }, readiness: { commit_sha: SHA, state: 'yes' } })), /activation a{64}: succeeded/);
  assert.match(formatStatus(platform({ base_ref: { kind: 'commit', value: SHA } })), /activation a{64}: unknown; missing from pending is not proof of success/);
  assert.match(formatStatus(platform({})), /Check status with exact SHA: \/cynap-status --commit a{64}/);
  assert.equal(parseStatusArgs(['--commit', SHA]).commit, SHA);
  assert.throws(() => parseStatusArgs(['--commit', 'short']), /Usage/);
});

test('an Admin reads the same /cynap-activate command an Owner reads; any other seat and an older server do not', () => {
  const print = (seat, next_action) => formatStatus({ ok: true, org: 'cynap-e2e', workspace: { root: '/w' }, proxies: [], commit: SHA,
    platform: { accepted_tip: SHA, base_ref: { kind: 'digest', value: TIP }, chain: [{ sha: SHA }], ...seat,
      pending: [{ commit_sha: SHA, state: 'pending_activation', next_action }] } });
  const approval = { kind: 'owner_approval_required', portal_path: '/x' };
  const admin = print({ can_approve: true }, approval);
  assert.equal(admin, print({ can_approve: true }, { kind: 'step_up_and_activate', command: `/cynap-activate ${SHA}` }));
  assert.equal(admin.match(new RegExp(`next: /cynap-activate ${SHA}`, 'g')).length, 2);
  for (const seat of [{}, { can_approve: false }, { can_approve: null }, { can_approve: true, baseline: { state: 'accepted', commit_sha: SHA } }]) {
    assert.match(print(seat, approval), /\n {4}next: owner_approval_required\n/);
    assert.doesNotMatch(print(seat, approval), /cynap-activate/);
  }
});

test('status reads the chain through MCP, shows degraded cause and stale local base', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cyn-status-'));
  const dir = join(root, 'CynapOperator', 'cynap-e2e');
  mkdirSync(dir, { recursive: true });
  try {
    writeStateAtomic(dir, { org: 'cynap-e2e', base: SHA, files: {} });
    const calls = [];
    const fetchImpl = async (_url, init) => {
      const name = JSON.parse(init.body).params.name;
      calls.push(name);
      assert.equal(name, 'workspace_status');
      return { ok: true, json: async () => ({ result: { structuredContent: {
        ok: true, accepted_tip: TIP, live_digest: null, deployment_state: 'degraded', frozen: { reason: 'manual' },
        chain: [{ sha: TIP, author_id: 'operator-1' }], pending: [{ commit_sha: TIP, state: 'pending_activation',
          next_action: { kind: 'blocked_by_chain', next_commit_sha: SHA } }],
      } } }) };
    };
    const result = await status({ cwd: dir, fetchImpl, probe: async () => ({ ok: true, pluginVersion: '0.19.30' }) });
    assert.equal(result.ok, true);
    assert.deepEqual(calls, ['workspace_status']);
    const output = formatStatus(result);
    assert.match(output, /cynap-e2e: UP.*plugin 0\.19\.30/);
    assert.match(output, /live deployment identity could not be read reliably/);
    assert.doesNotMatch(output, /deployment: /);
    // An older server (no base_ref, no readiness) degrades to unknown, never a guessed label.
    assert.match(output, /live commit: unknown\nready: unknown\n/);
    assert.match(output, new RegExp(`tip ${TIP}: accepted, not activated`));
    assert.match(output, /blocked by a{64}/);
    assert.match(output, /chain frozen: recovery currently needs a platform admin/);
    assert.match(output, /next: read-only diagnosis.*Frozen handler activation: decision tree.*workspace-activation-incomplete runbook/);
    assert.match(output, /pull before editing/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('status --dir cannot query another org: a workspace saved for a different org is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cyn-status-'));
  const cwd = join(root, 'CynapOperator', 'cynap-e2e');
  const other = join(root, 'CynapOperator', 'other', 'cynap-other');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(other, { recursive: true });
  try {
    writeStateAtomic(other, { org: 'other', base: SHA, files: {} });
    const fetchImpl = async () => assert.fail('no platform call may be made for a mismatched workspace');
    await assert.rejects(
      status({ cwd, argv: ['--dir', other], fetchImpl, probe: async () => ({ ok: true }) }),
      /workspace mismatch.*"other".*connected org is "cynap-e2e"/
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('status finds the default cynap-<org> workspace under the connect directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cyn-status-'));
  const cwd = join(root, 'CynapOperator', 'cynap-e2e');
  const child = join(cwd, 'cynap-cynap-e2e');
  mkdirSync(child, { recursive: true });
  try {
    writeStateAtomic(child, { org: 'cynap-e2e', base: SHA, files: {} });
    const fetchImpl = async () => ({ ok: true, json: async () => ({ result: { structuredContent: {
      ok: true, accepted_tip: TIP, deployment_state: 'ok', chain: [], pending: [] } } }) });
    const result = await status({ cwd, fetchImpl, probe: async () => ({ ok: true }) });
    assert.equal(result.workspace.root, child);
    assert.equal(result.localBase, SHA);
    assert.equal(result.behind, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// the live commit, its readiness from the server marker, and an unactivated tip.
test('status names the live commit, its readiness, and a tip that is accepted but not activated', () => {
  const base = { ok: true, org: 'cynap-e2e', workspace: { root: '/w' }, proxies: [] };
  const platform = (over) => ({ ...base, platform: { ok: true, accepted_tip: TIP, live_digest: 'f'.repeat(64),
    deployment_state: 'deployed', base_ref: { kind: 'commit', value: SHA }, chain: [], pending: [], ...over } });
  const ready = formatStatus(platform({ readiness: { commit_sha: SHA, state: 'yes' } }));
  assert.match(ready, new RegExp(`live commit: ${SHA}\\nready: yes\\ntip ${TIP}: accepted, not activated`));
  assert.doesNotMatch(ready, /deployment: deployed/);
  assert.match(formatStatus(platform({ readiness: { commit_sha: SHA, state: 'projecting' } })), /ready: projecting/);
  assert.match(formatStatus(platform({ readiness: { commit_sha: SHA, state: 'failed' } })), /ready: failed/);
  assert.match(formatStatus(platform({})), /ready: unknown/); // older server: no readiness field
  const caughtUp = formatStatus(platform({ accepted_tip: SHA, readiness: { commit_sha: SHA, state: 'yes' } }));
  assert.doesNotMatch(caughtUp, /accepted, not activated/);
  assert.match(formatStatus(platform({ base_ref: { kind: 'digest', value: SHA } })), /live commit: none \(no commit activated yet\)\nready: unknown/);
});

// A handler-code activation moves the live commit but not the manifest digest: the digest line
// must say it covers config only, never read as "what is live".
test('status labels the manifest digest as config-only after a handler-only activation', () => {
  const output = formatStatus({ ok: true, org: 'cynap-e2e', workspace: { root: '/w' }, proxies: [],
    platform: { ok: true, accepted_tip: SHA, live_digest: 'f'.repeat(64), deployment_state: 'deployed',
      base_ref: { kind: 'commit', value: SHA }, readiness: { commit_sha: SHA, state: 'yes' }, chain: [], pending: [] } });
  assert.match(output, new RegExp(`live commit: ${SHA}\\nready: yes`));
  assert.match(output, new RegExp(`config digest: ${'f'.repeat(64)} \\(config files only; handler code is not in it\\)`));
  assert.doesNotMatch(output, /live digest/);
});

test('the last failure prints its message under its code, with control characters removed', () => {
  const output = formatStatus({ ok: true, org: 'cynap-e2e', workspace: { root: '/w' }, proxies: [],
    platform: { ok: true, accepted_tip: SHA, base_ref: { kind: 'commit', value: SHA }, chain: [], pending: [], channels: [],
      last_failure: { code: 'webchat_provisioning_failed', message: 'Nothing went live.\u001b[2J An Owner verifies the domain.' } } });
  assert.match(output, /last failure: webchat_provisioning_failed\n {2}Nothing went live\..*An Owner verifies the domain\./);
  assert.ok(!output.includes('\u001b'));
});

test('a live commit whose channel is not on never reads as only succeeded', () => {
  const read = (channels) => formatStatus({ ok: true, org: 'cynap-e2e', workspace: { root: '/w' }, proxies: [], commit: SHA,
    platform: { ok: true, accepted_tip: SHA, base_ref: { kind: 'commit', value: SHA }, readiness: { commit_sha: SHA, state: 'yes' }, chain: [], pending: [], channels } });
  const on = { channel: 'webchat', bot_slug: 'site-chat', state: 'on', reason: null, remedy: null };
  const off = { channel: 'email', bot_slug: 'front-desk', state: 'not_set_up', reason: 'solution_not_wired', remedy: 'Commit the binding again with any byte changed.' };
  assert.match(read([on]), /succeeded \(live commit; native readiness yes\)\n/);
  assert.doesNotMatch(read([on]), /website chat/);
  assert.match(read([on, off]), /mailbox front-desk: not set up \(solution_not_wired\)\n {2}next: Commit the binding again/);
  assert.match(read([on, off]), /succeeded \(.*\), but see the website chat and mailbox lines above/);
  assert.match(read([{ ...on, state: 'still_on', reason: 'x', remedy: 'y' }]), /website chat site-chat: removed, but still on/);
  assert.match(read(null), /channels: could not be read[\s\S]*succeeded \(.*\), but see/);
});
