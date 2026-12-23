// Integration-style tests for /cynap-push. Every MCP call is a
// fake fetch — no network, no real proxy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { builtSurfaceIds, main, parsePushArgs, push } from '../bin/cynap-push.mjs';
import { stablePortForSlug } from '../lib/connect.mjs';
import { formatRefusal, formatSurfaceRefusal, formatValidationErrors } from '../lib/format-refusal.mjs';
import { readState, sha256Hex, writeStateAtomic, WorkspaceSyncError } from '../lib/workspace-sync.mjs';

const NEW_SHA = 'd'.repeat(64);

function scratchDir() {
  return mkdtempSync(join(tmpdir(), 'cyn1998-c2p-push-'));
}

function fakeFetch(handlers) {
  return async (_url, init) => {
    const body = JSON.parse(init.body);
    const { name, arguments: args } = body.params;
    const handler = handlers[name];
    if (!handler) throw new Error(`fakeFetch: no handler registered for tool "${name}"`);
    const toolResult = await handler(args);
    return { ok: true, json: async () => ({ result: { structuredContent: toolResult } }) };
  };
}

function noChecksOnLive() {
  return { workspace_tree: ({ commit }) => (commit === 'live' ? { ok: true, commit_sha: 'live-sha', entries: [] } : (() => { throw new Error('unexpected workspace_tree call'); })()) };
}

test('push: no .cynap/state.json refuses with a clear message', async () => {
  const dir = scratchDir();
  try {
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl: fakeFetch({}) });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'no_state');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: local tree matching the base exactly is a no-op — no MCP calls made', async () => {
  const dir = scratchDir();
  try {
    writeFileSync(join(dir, 'a.json'), '{}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: { 'a.json': sha256Hex(Buffer.from('{}')) } });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl: fakeFetch({}) });
    assert.equal(result.ok, true);
    assert.equal(result.noop, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: refuses locally on a git-entrance-only kind, naming the entrance — no MCP calls made', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'reclaims.json'), '[]'); // reclaims → DEFERRED_ACTIVATION_KINDS
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl: fakeFetch({}) });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'kind_not_activatable');
    assert.deepEqual(result.refusals, [{ path: 'reclaims.json', kind: 'reclaims', entrance: 'git' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push --dry-run names an unknown path even when other changes span irreversible effects', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'));
    writeFileSync(join(dir, 'automations', 'first.ts'), '');
    writeFileSync(join(dir, 'automations', 'second.ts'), '');
    writeFileSync(join(dir, 'unexpected.txt'), '');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '--dry-run', '-m', 'edit'], fetchImpl: fakeFetch({}) });
    assert.equal(result.reason, 'kind_not_activatable');
    assert.match(result.message, /unexpected\.txt: unknown/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: a batch of deleted handler sources passes the local effect check; mixed with a live handler it refuses', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    const files = { 'automations/ghost-a.ts': 'a'.repeat(64), 'automations/ghost-b.ts': 'b'.repeat(64) };
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files });
    // Past the local pre-check the push reaches the server, which alone decides orphanhood.
    await assert.rejects(
      push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'prune'], fetchImpl: fakeFetch({}) }),
      /no handler registered/,
    );

    writeFileSync(join(dir, 'automations', 'live.ts'), 'export default async () => 1;');
    const mixed = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'prune'], fetchImpl: fakeFetch({}) });
    assert.equal(mixed.ok, false);
    assert.equal(mixed.reason, 'commit_spans_irreversible_effects');
    assert.deepEqual(mixed.effects, ['handler:ghost-a', 'handler:ghost-b', 'handler:live']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: a checks/ failure against the PLANNED bytes refuses, with no skip flag', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'sync.json'), JSON.stringify({ enabled: false }));
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });

    const suite = JSON.stringify({
      id: 's1',
      assertions: [{ op: 'json_path_equals', file: 'automations/sync.json', path: '$.enabled', equals: true }],
    });

    const fetchImpl = fakeFetch({
      workspace_tree: ({ commit }) => {
        assert.equal(commit, 'live');
        return { ok: true, commit_sha: 'live-sha', entries: [{ path: 'checks/suite.json', kind: 'checks', type: 'file' }] };
      },
      workspace_get_file: ({ path, commit }) => {
        assert.equal(path, 'checks/suite.json');
        assert.equal(commit, 'live');
        return { ok: true, path, kind: 'checks', encoding: 'utf8', content: suite };
      },
      workspace_validate: () => {
        throw new Error('workspace_validate must not be called after a checks failure');
      },
      workspace_commit: () => {
        throw new Error('workspace_commit must not be called after a checks failure');
      },
    });

    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'checks_failed');
    assert.match(result.message, /already accepted; change it in its own push first/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: workspace_validate refusal stops before any commit', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const fetchImpl = fakeFetch({
      ...noChecksOnLive(),
      workspace_validate: () => ({ ok: false, code: 'validation_failed' }),
      workspace_commit: () => {
        throw new Error('workspace_commit must not be called after a validate refusal');
      },
    });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'validation_failed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: connected org A with --dir at B workspace refuses; at A workspace is allowed', async () => {
  const dir = scratchDir();
  try {
    writeFileSync(join(dir, 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'some-other-org', base: 'b'.repeat(64), files: {} });
    await assert.rejects(push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '--dry-run'], fetchImpl: fakeFetch({}) }),
      (error) => error instanceof WorkspaceSyncError && /some-other-org/.test(error.message) && /cynap-e2e/.test(error.message) && /state\.json/.test(error.message));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('push: --dry-run stops after validate — workspace_commit is never called', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const fetchImpl = fakeFetch({
      ...noChecksOnLive(),
      workspace_validate: () => ({ ok: true, status: 'passed' }),
      workspace_commit: () => {
        throw new Error('workspace_commit must not be called during --dry-run');
      },
    });
    const phases = [];
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '--dry-run'], fetchImpl,
      onPhase: (phase) => phases.push(phase) });
    assert.equal(result.ok, true);
    assert.equal(result.dryRun, true);
    assert.deepEqual(result.plan.creates, ['automations/a.json']);
    assert.ok(phases.some((phase) => phase.includes('validating')));
    assert.equal(result.checkBase, 'live-sha');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A validation RUN that failed has no `ok` field — `{ status: 'failed', errors }` — and
// is what workspace_commit then refuses with `validation_failed`. Reading only `ok === false` let
// a dry run report bytes as pushable that the commit refused.
for (const dryRun of [true, false]) {
  test(`push: a FAILED validation run is a refusal${dryRun ? ' under --dry-run' : ''} — workspace_commit is never called`, async () => {
    const dir = scratchDir();
    try {
      mkdirSync(join(dir, 'automations'), { recursive: true });
      writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
      writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
      const finding = {
        severity: 'error',
        code: 'validation_failed',
        path: 'automations/a.ts',
        message: "TS2353 at automations/a.ts:3:5 — 'order_by' does not exist in type 'AdvancedQueryParams'.",
      };
      const fetchImpl = fakeFetch({
        ...noChecksOnLive(),
        workspace_validate: () => ({ phase: 'pre_commit', status: 'failed', errors: [finding], warnings: [] }),
        workspace_commit: () => {
          throw new Error('workspace_commit must not be called after a failed validation run');
        },
      });
      const argv = dryRun ? ['--dir', dir, '--dry-run'] : ['--dir', dir, '-m', 'edit'];
      const result = await push({ cwd: '/tmp/op/cynap-e2e', argv, fetchImpl });
      assert.equal(result.ok, false);
      assert.equal(result.dryRun, undefined);
      assert.equal(result.reason, 'validation_failed');
      assert.deepEqual(result.validationErrors, [finding]);
      assert.match(formatValidationErrors(result.validationErrors), /automations\/a\.ts: TS2353 at/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('push: a successful commit updates state and reports the chain position, with no activation yet', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const fetchImpl = fakeFetch({
      ...noChecksOnLive(),
      workspace_validate: () => ({ ok: true, status: 'passed', price_catalog_revision: 'c'.repeat(64) }),
      workspace_commit: (args) => {
        assert.equal(args.expected_head_sha, 'b'.repeat(64));
        assert.equal(args.message, 'edit');
        assert.equal(args.expected_price_catalog_revision, 'c'.repeat(64));
        return { ok: true, commit: { commit_sha: NEW_SHA, parent_commit_sha: args.expected_head_sha, created_at: '2026-09-21T00:00:00Z' } };
      },
      workspace_get_commit: ({ sha }) => {
        assert.equal(sha, NEW_SHA);
        return { ok: true, commit: {}, state: 'pending', position: 0, operations: [] };
      },
    });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl });
    assert.equal(result.ok, true);
    assert.equal(result.commitSha, NEW_SHA);
    assert.equal(result.replayed, false);
    assert.equal(result.state, 'pending');
    assert.equal(result.position, 0);
    assert.equal(result.activation, null);

    const state = readState(dir);
    assert.equal(state.base, NEW_SHA);
    assert.deepEqual(state.files, { 'automations/a.json': sha256Hex(Buffer.from('{"x":1}')) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push carries the commit next action into its result before activation', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const command = `/cynap-activate ${NEW_SHA}`;
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl: fakeFetch({
      ...noChecksOnLive(), workspace_validate: () => ({ ok: true, status: 'passed' }),
      workspace_commit: () => ({ ok: true, commit: { commit_sha: NEW_SHA },
        activation: { state: 'pending_activation', next_action: { kind: 'step_up_and_activate', command } } }),
      workspace_get_commit: () => ({ ok: true, state: 'pending' }),
    }) });
    assert.equal(result.nextAction.command, command);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('push: parent_mismatch names the current tip and tells the caller to pull', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const fetchImpl = fakeFetch({
      ...noChecksOnLive(),
      workspace_validate: () => ({ ok: true, status: 'passed' }),
      workspace_commit: () => ({
        ok: false,
        code: 'parent_mismatch',
        message: 'expected_head_sha does not match the accepted tip.',
        tip: { sha: 'e'.repeat(64), author_id: 'roee', message: 'a prior commit' },
      }),
    });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'parent_mismatch');
    assert.equal(result.tip.sha, 'e'.repeat(64));
    assert.match(result.message, /cynap-pull/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: chain_full names the depth and the incoming commit sha', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const fetchImpl = fakeFetch({
      ...noChecksOnLive(),
      workspace_validate: () => ({ ok: true, status: 'passed' }),
      workspace_commit: () => ({
        ok: false,
        code: 'chain_full',
        message: 'The accepted chain already holds 10 pending commits.',
        depth: 10,
        next_commit_sha: 'f'.repeat(64),
      }),
    });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'chain_full');
    assert.equal(result.depth, 10);
    assert.equal(result.nextCommitSha, 'f'.repeat(64));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: a symlink anywhere in the local tree refuses', async () => {
  const dir = scratchDir();
  try {
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    writeFileSync(join(dir, 'a.json'), '{}');
    const { symlinkSync } = await import('node:fs');
    symlinkSync(join(dir, 'a.json'), join(dir, 'evil.json'));
    await assert.rejects(
      push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl: fakeFetch({}) }),
      (error) => error instanceof WorkspaceSyncError && error.path === 'evil.json'
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Surface refusals and the no-change rebuild commit.

test('push: a surface gate refusal returns its code, findings, hint and retryability', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'surfaces', 'ops-board'), { recursive: true });
    writeFileSync(join(dir, 'surfaces', 'ops-board', 'index.tsx'), 'window.parent.postMessage(1)');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const findings = [{ rule: 'raw_post_message', file: 'index.tsx', line: 1, column: 1, message: 'postMessage is not allowed.' }];
    const fetchImpl = fakeFetch({
      ...noChecksOnLive(),
      workspace_validate: () => ({ ok: true, status: 'passed' }),
      workspace_commit: () => ({ ok: false, code: 'surface_lint_failed', message: 'workspace_commit refused: surface_lint_failed', hint: 'Use the SDK hooks.', findings, retryable: false }),
    });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'surface'], fetchImpl });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'surface_lint_failed');
    assert.deepEqual(result.findings, findings);
    assert.equal(result.hint, 'Use the SDK hooks.');
    assert.equal(result.retryable, false);
    const block = formatSurfaceRefusal(result);
    assert.match(block, /index\.tsx:1:1: postMessage is not allowed\. \[raw_post_message\]/);
    assert.match(block, /Fix: Use the SDK hooks\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: --rebuild commits with no file changes and names the surface', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'surfaces', 'ops-board'), { recursive: true });
    writeFileSync(join(dir, 'surfaces', 'ops-board', 'index.tsx'), 'export default () => null;');
    writeStateAtomic(dir, {
      org: 'cynap-e2e',
      base: 'b'.repeat(64),
      files: { 'surfaces/ops-board/index.tsx': sha256Hex(Buffer.from('export default () => null;')) },
    });
    let committedArgs = null;
    const fetchImpl = fakeFetch({
      ...noChecksOnLive(),
      workspace_validate: () => ({ ok: true, status: 'passed' }),
      workspace_commit: (args) => {
        committedArgs = args;
        return { ok: true, commit: { commit_sha: NEW_SHA, parent_commit_sha: 'b'.repeat(64), created_at: 'now' } };
      },
      workspace_get_commit: () => ({ ok: true, commit: {}, state: 'pending', position: 1, operations: [] }),
    });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'rebuild', '--rebuild', 'ops-board'], fetchImpl });
    assert.equal(result.ok, true);
    assert.deepEqual(committedArgs.changes, { operations: [] });
    assert.equal(committedArgs.rebuild_surface_id, 'ops-board');
    assert.equal(readState(dir).base, NEW_SHA);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: --rebuild refuses a value that is not a surface id', async () => {
  await assert.rejects(
    push({ cwd: '/tmp/op/cynap-e2e', argv: ['-m', 'x', '--rebuild', '../etc'], fetchImpl: fakeFetch({}) }),
    /--rebuild needs a surface id/
  );
});

// A refusal names its reason — every finding with its code, path, line and message, and
// the validation run id — on both the dry run and the real push. `validation_failed` alone is not one.
const RUN_ID = '11111111-2222-4333-8444-555555555555';
const FINDING = {
  severity: 'error',
  code: 'validation_failed',
  path: 'automations/a.ts',
  line: 3,
  message: "Missing default export.",
};

for (const dryRun of [true, false]) {
  test(`push: a refused validation run prints every error and the run id${dryRun ? ' (dry run)' : ''}`, async () => {
    const dir = scratchDir();
    try {
      mkdirSync(join(dir, 'automations'), { recursive: true });
      writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
      writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
      const run = { id: RUN_ID, phase: 'pre_commit', status: 'failed', errors: [FINDING], warnings: [] };
      const fetchImpl = fakeFetch({
        ...noChecksOnLive(),
        workspace_validate: () => run,
        workspace_commit: () => ({ ok: false, code: 'validation_failed', run }),
      });
      const argv = dryRun ? ['--dir', dir, '--dry-run'] : ['--dir', dir, '-m', 'edit'];
      const result = await push({ cwd: '/tmp/op/cynap-e2e', argv, fetchImpl });
      assert.equal(result.ok, false);
      assert.equal(result.validationRunId, RUN_ID);
      const text = formatRefusal(result);
      assert.match(text, /\[validation_failed\] automations\/a\.ts:3: Missing default export\./);
      assert.match(text, new RegExp(`validation run: ${RUN_ID}`));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('push: a real commit refusal from the server (validation_failed) prints its run errors and id', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const fetchImpl = fakeFetch({
      ...noChecksOnLive(),
      workspace_validate: () => ({ id: RUN_ID, status: 'passed', errors: [], warnings: [] }),
      workspace_commit: () => ({ ok: false, code: 'validation_failed', run: { id: RUN_ID, status: 'failed', errors: [FINDING] } }),
    });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl });
    assert.equal(result.reason, 'validation_failed');
    assert.deepEqual(result.validationErrors, [FINDING]);
    assert.match(formatRefusal(result), /validation run: 1111/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: a structured refusal without a run (gate_change_not_alone) prints its message and paths', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const refusal = {
      ok: false,
      code: 'gate_change_not_alone',
      gate_change_paths: ['checks/x.check.json'],
      other_paths: ['automations/a.json'],
      message: 'checks/x.check.json changes an existing checks suite, and the changeset also touches automations/a.json. Commit a gate change alone.',
    };
    for (const dryRun of [true, false]) {
      const fetchImpl = fakeFetch({ ...noChecksOnLive(), workspace_validate: () => refusal, workspace_commit: () => refusal });
      const argv = dryRun ? ['--dir', dir, '--dry-run'] : ['--dir', dir, '-m', 'edit'];
      const result = await push({ cwd: '/tmp/op/cynap-e2e', argv, fetchImpl });
      assert.equal(result.reason, 'gate_change_not_alone');
      const text = formatRefusal(result);
      assert.match(text, /gate_change_not_alone/);
      assert.match(text, /Commit a gate change alone/);
      assert.match(text, /gate_change_paths: checks\/x\.check\.json/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A surface push prints a candidate URL per built surface (and
// `candidate_urls` in --json) plus the builder's warnings; a non-surface push prints neither.
function withHealth(fetchImpl, mintHost) {
  return async (url, init) =>
    init?.method === 'GET' && String(url).endsWith('/health')
      ? { ok: true, json: async () => ({ ok: true, status: 'ready', mintHost }) }
      : fetchImpl(url, init);
}

function surfacePushFixture(dir, extraCommit = {}, extraRead = {}) {
  mkdirSync(join(dir, 'surfaces', 'ops-board'), { recursive: true });
  writeFileSync(join(dir, 'surfaces', 'ops-board', 'index.tsx'), 'export default () => null;');
  mkdirSync(join(dir, 'automations'), { recursive: true });
  writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
  writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
  return withHealth(
    fakeFetch({
      ...noChecksOnLive(),
      workspace_validate: () => ({ ok: true, status: 'passed' }),
      workspace_commit: () => ({
        ok: true,
        commit: { commit_sha: NEW_SHA, parent_commit_sha: 'b'.repeat(64), created_at: 'now' },
        ...extraCommit,
      }),
      workspace_get_commit: () => ({ ok: true, commit: {}, state: 'pending', position: 1, operations: [], ...extraRead }),
    }),
    'https://staging.cynap.ai'
  );
}

test('push: a surface commit returns one candidate URL per built surface and the builder warnings', async () => {
  const dir = scratchDir();
  try {
    const warning = { rule: 'color_literal', file: 'surfaces/ops-board/index.tsx', line: 3, message: '2 colour literals outside the theme file.' };
    const fetchImpl = surfacePushFixture(dir, { surface_warnings: [warning] });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'surface'], fetchImpl });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.candidateUrls, [`https://staging.cynap.ai/cynap-e2e/_surface-candidate/${NEW_SHA}/ops-board/`]);
    assert.deepEqual(result.surfaceWarnings, [warning]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: a page with no landing view gets a candidate URL on its entry route', async () => {
  const dir = scratchDir();
  try {
    const fetchImpl = surfacePushFixture(dir, {}, { surface_entry_paths: { 'ops-board': 'board' } });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'surface'], fetchImpl });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.candidateUrls, [`https://staging.cynap.ai/cynap-e2e/_surface-candidate/${NEW_SHA}/ops-board/board`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: prints the candidate line and warnings, and candidate_urls in --json', async () => {
  const warning = { rule: 'write_via_use_tool', message: 'Prefer useMutation.' };
  const run = async (extraArgv) => {
    const dir = scratchDir();
    const writes = [];
    const original = { out: process.stdout.write, err: process.stderr.write };
    process.stdout.write = (chunk) => (writes.push(String(chunk)), true);
    process.stderr.write = () => true;
    try {
      const fetchImpl = surfacePushFixture(dir, { surface_warnings: [warning] });
      await main(['--dir', dir, '-m', 'surface', ...extraArgv], { cwd: '/tmp/op/cynap-e2e', fetchImpl });
    } finally {
      process.stdout.write = original.out;
      process.stderr.write = original.err;
      rmSync(dir, { recursive: true, force: true });
    }
    return writes.join('');
  };
  const url = `https://staging.cynap.ai/cynap-e2e/_surface-candidate/${NEW_SHA}/ops-board/`;
  const human = await run([]);
  assert.match(human, new RegExp(`^committed ${NEW_SHA}`, 'm'));
  assert.ok(human.includes(`candidate: ${url}\n`), human);
  assert.ok(human.includes('warning: [write_via_use_tool] Prefer useMutation.'), human);
  const json = JSON.parse(await run(['--json']));
  assert.deepEqual(json.candidate_urls, [url]);
  assert.deepEqual(json.surface_warnings, [warning]);
  process.exitCode = 0;
});

// A Build Fact matched to the push is advice, printed after the commit and after a dry
// run's validation line, naming the fact id; it never refuses the push.
const FACT_WARNING = {
  source: 'build_fact', rule: 'build_fact_advisory', fact_id: 'fact:advanced-query-page-by-row-width',
  file: 'automations/handlers/h/handler.ts', message: 'Both ceilings reject it as READ_TOO_LARGE.', suggested_fix: 'Page with a smaller explicit limit.',
};
const captureStdout = async (body) => {
  const writes = [];
  const original = { out: process.stdout.write, err: process.stderr.write };
  process.stdout.write = (chunk) => (writes.push(String(chunk)), true);
  process.stderr.write = () => true;
  try { await body(); } finally { process.stdout.write = original.out; process.stderr.write = original.err; }
  return writes.join('');
};
const FACT_LINE = 'build fact [fact:advanced-query-page-by-row-width] automations/handlers/h/handler.ts: Both ceilings reject it as READ_TOO_LARGE.\n  fix: Page with a smaller explicit limit.\n';

test('push: a Build Fact warning on the commit is printed as advice with its fact id', async () => {
  const dir = scratchDir();
  try {
    const out = await captureStdout(() => main(['--dir', dir, '-m', 'surface'], {
      cwd: '/tmp/op/cynap-e2e', fetchImpl: surfacePushFixture(dir, { surface_warnings: [FACT_WARNING] }),
    }));
    assert.match(out, new RegExp(`^committed ${NEW_SHA}`, 'm'));
    assert.ok(out.includes(FACT_LINE), out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    process.exitCode = 0;
  }
});

test('push: --dry-run prints the Build Fact advice of the validation run', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    const fetchImpl = fakeFetch({
      ...noChecksOnLive(),
      workspace_validate: () => ({
        ok: true, status: 'passed',
        warnings: [{
          severity: 'warning', code: 'build_fact_advisory', fact_id: FACT_WARNING.fact_id, path: FACT_WARNING.file,
          message: FACT_WARNING.message, suggested_fix: FACT_WARNING.suggested_fix,
        }],
      }),
    });
    const out = await captureStdout(() => main(['--dir', dir, '--dry-run'], { cwd: '/tmp/op/cynap-e2e', fetchImpl }));
    assert.ok(out.includes('validation: passed'), out);
    assert.ok(out.includes(FACT_LINE), out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    process.exitCode = 0;
  }
});

test('push: a non-surface push builds nothing and carries no candidate URL', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'automations'), { recursive: true });
    writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
    writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
    let healthRead = false;
    const fetchImpl = async (url, init) => {
      if (init?.method === 'GET') healthRead = true;
      return fakeFetch({
        ...noChecksOnLive(),
        workspace_validate: () => ({ ok: true, status: 'passed' }),
        workspace_commit: () => ({ ok: true, commit: { commit_sha: NEW_SHA, parent_commit_sha: 'b'.repeat(64), created_at: 'now' } }),
        workspace_get_commit: () => ({ ok: true, commit: {}, state: 'pending', position: 1, operations: [] }),
      })(url, init);
    };
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'notes'], fetchImpl });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.candidateUrls, []);
    assert.equal(healthRead, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('builtSurfaceIds: a surface deleted outright builds nothing; a rebuild builds its surface', () => {
  const plan = { creates: [], updates: ['surfaces/a/index.tsx'], deletes: ['surfaces/b/index.tsx', 'surfaces/b/routes.json'] };
  assert.deepEqual(builtSurfaceIds(plan, { 'surfaces/a/index.tsx': 'x' }, null), ['a']);
  assert.deepEqual(builtSurfaceIds({ creates: [], updates: [], deletes: [] }, { 'surfaces/c/index.tsx': 'x' }, 'c'), ['c']);
});

test('push: without a readable proxy /health the candidate line is the portal path alone', async () => {
  const dir = scratchDir();
  try {
    const fetchImpl = surfacePushFixture(dir);
    const noHealth = async (url, init) => (init?.method === 'GET' ? { ok: false } : fetchImpl(url, init));
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'surface'], fetchImpl: noHealth });
    assert.deepEqual(result.candidateUrls, [`/cynap-e2e/_surface-candidate/${NEW_SHA}/ops-board/`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The server validates the overview and Request authority.
function overviewHarness(dir, onCommit, handlers = {}) {
  mkdirSync(join(dir, 'automations'), { recursive: true });
  writeFileSync(join(dir, 'automations', 'a.json'), '{"x":1}');
  writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
  return fakeFetch({
    ...noChecksOnLive(),
    workspace_status: () => ({ ok: true, org_slug: 'cynap-e2e' }),
    workspace_validate: () => ({ ok: true, status: 'passed' }),
    workspace_commit: (args) => {
      onCommit(args);
      return { ok: true, commit: { commit_sha: NEW_SHA, parent_commit_sha: args.expected_head_sha, created_at: '2026-10-08T00:00:00Z' } };
    },
    workspace_get_commit: () => ({ ok: true, commit: {}, state: 'pending', position: 0, operations: [] }),
    ...handlers,
  });
}

test('push --request resolves the number and forwards the exact id, overview and parent', async () => {
  const dir = scratchDir();
  try {
    // Deliberately not a valid overview: push must not judge it (the server owns the shape).
    const overview = { what_changed: 'x', intended_outcomes: [{ outcome: 'o', scope_lines: [] }], unknown_key: 1 };
    let sent;
    const fetchImpl = overviewHarness(dir, (args) => { sent = args; }, {
      request_get: (args) => {
        assert.deepEqual(args, { number: 42 });
        return { request: { id: 'same-org-request', number: 42 } };
      },
    });
    writeFileSync(join(dir, '.cynap', 'change-overview.json'), JSON.stringify(overview));
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '--request', '42', '-m', 'edit'], fetchImpl });
    assert.equal(result.ok, true);
    assert.deepEqual(sent.change_overview, overview);
    assert.equal(sent.request_id, 'same-org-request');
    assert.equal(sent.expected_head_sha, 'b'.repeat(64));
    assert.equal(existsSync(join(dir, '.cynap', 'change-overview.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// An older backend strips the field and answers success.
for (const { name, listed, dropped } of [
  { name: 'an older backend gets no links and the file is kept', listed: { what_changed: {} }, dropped: true },
  { name: 'a backend that lists the field gets the links and the file is deleted', listed: { what_changed: {}, touched_links: {} }, dropped: false },
]) {
  test(`push with touched_links: ${name}`, async () => {
    const dir = scratchDir();
    try {
      const unlinked = { what_changed: 'x', touched_automations: ['a', 'b'] };
      const linked = { ...unlinked, touched_links: [{ from: 'a', to: 'b' }] };
      const path = join(dir, '.cynap', 'change-overview.json');
      const catalog = { tools: [{ name: 'workspace_commit', inputSchema: { properties: { change_overview: { properties: listed } } } }] };
      let sent;
      const callTool = overviewHarness(dir, (args) => { sent = args; });
      const fetchImpl = async (url, init) => (JSON.parse(init.body).method === 'tools/list'
        ? { ok: true, json: async () => ({ result: catalog }) } : callTool(url, init));
      writeFileSync(path, JSON.stringify(linked));
      const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl });
      assert.equal(result.ok, true);
      assert.deepEqual(sent.change_overview, dropped ? unlinked : linked);
      assert.equal(existsSync(path), dropped);
      assert.equal(result.touchedLinksDropped, dropped);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('plain push without an overview file sends neither change_overview nor request_id', async () => {
  const dir = scratchDir();
  try {
    let sent;
    const fetchImpl = overviewHarness(dir, (args) => { sent = args; });
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl });
    assert.equal(result.ok, true);
    assert.equal('change_overview' in sent, false);
    assert.equal('request_id' in sent, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('push: an unparseable overview file stops before any MCP call and keeps the file', async () => {
  const dir = scratchDir();
  try {
    overviewHarness(dir, () => {});
    writeFileSync(join(dir, '.cynap', 'change-overview.json'), '{not json');
    const result = await push({ cwd: '/tmp/op/cynap-e2e', argv: ['--dir', dir, '-m', 'edit'], fetchImpl: async () => { throw new Error('no MCP call expected'); } });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'change_overview_unreadable');
    assert.equal(existsSync(join(dir, '.cynap', 'change-overview.json')), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parsePushArgs: Request number grammar and incompatible flags', () => {
  assert.equal(parsePushArgs(['--request', '999999999999999', '-m', 'm']).requestNumber, 999999999999999);
  for (const number of ['', '0', '-1', '1e2', '1234567890123456']) {
    assert.throws(() => parsePushArgs(['--request', number, '-m', 'm']), /Request number/);
  }
  assert.throws(() => parsePushArgs(['--dry-run', '--request']), /Request number/);
  assert.throws(() => parsePushArgs(['--request', '1', '--request', '2', '-m', 'm']), /once/);
  assert.throws(() => parsePushArgs(['--request', '1', '--rebuild', 'surface', '-m', 'm']), /--rebuild/);
  assert.throws(() => parsePushArgs(['--request', '1', '--baseline']), /--baseline/);
  for (const flag of ['--request-id', '--overview']) {
    assert.throws(() => parsePushArgs([flag, 'x', '-m', 'm']), /unrecognized argument/);
  }
});

for (const flag of ['--dry-run', '--request']) {
  test(`parsePushArgs: refuses ${flag} as a commit message`, () => {
    assert.throws(() => parsePushArgs(['--request', '42', '-m', flag]), /-m needs a value/);
  });
}

test('push --request dry-run prints the resolved Request and preserves local state', async (t) => {
  const dir = scratchDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fetchImpl = overviewHarness(dir, () => assert.fail('dry-run committed'), {
    request_get: () => ({ request: { number: 42, id: 'request-42' } }),
  });
  const overview = join(dir, '.cynap', 'change-overview.json');
  writeFileSync(overview, '{}');
  const argv = ['--dir', dir, '--request', '42', '--dry-run'];
  const context = { cwd: '/tmp/op/cynap-e2e', fetchImpl };
  const text = await captureStdout(() => main(argv, context));
  assert.match(text, /^Request 42 \(request-42\)$/m);
  const report = JSON.parse(await captureStdout(() => main([...argv, '--json'], context)));
  assert.equal(report.dryRun, true);
  assert.deepEqual(report.request, { number: 42, id: 'request-42' });
  assert.equal(readState(dir).base, 'b'.repeat(64));
  assert.equal(existsSync(overview), true);
});

test('push --request refuses no changes, missing overview and failed lookup before any write', async (t) => {
  const dir = scratchDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const argv = ['--dir', dir, '--request', '42', '-m', 'edit'];
  const run = (handlers) => push({ cwd: '/tmp/op/cynap-e2e', argv, fetchImpl: fakeFetch({
    workspace_status: () => ({ ok: true, org_slug: 'cynap-e2e' }),
    ...handlers,
  }) });
  writeStateAtomic(dir, { org: 'cynap-e2e', base: 'b'.repeat(64), files: {} });
  assert.equal((await run({})).reason, 'no_changes');
  overviewHarness(dir, () => assert.fail('refused push committed'));
  assert.equal((await run({})).reason, 'change_overview_required');
  writeFileSync(join(dir, '.cynap', 'change-overview.json'), '{}');
  assert.equal((await run({ request_get: () => ({ request: null }) })).reason, 'request_not_found');
  assert.equal((await run({ request_get: () => ({ request: { number: 41, id: 'wrong' } }) })).reason, 'request_lookup_failed');
  assert.equal((await run({ request_get: () => { throw new Error('transport failure'); } })).reason, 'request_lookup_failed');
  assert.equal((await run({ request_get: () => ({ ok: false, code: 'forbidden_actor' }) })).reason, 'request_lookup_failed');
});

test('push --request refuses a foreign Org before lookup on default shared and explicit proxy ports', async (t) => {
  const dir = scratchDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const org = 'review-org-15';
  const foreignOrg = 'review-org-26';
  assert.equal(stablePortForSlug(org), stablePortForSlug(foreignOrg));

  const parent = 'b'.repeat(64);
  const serveForeignOrg = overviewHarness(dir, () => {}, {
    workspace_status: () => ({ ok: true, org_slug: foreignOrg, accepted_tip: parent }),
    request_get: () => ({ request: { number: 42, id: 'foreign-request' } }),
  });
  writeStateAtomic(dir, { org, base: parent, files: {} });
  writeFileSync(join(dir, '.cynap', 'change-overview.json'), '{}');

  const sharedUrl = `http://127.0.0.1:${stablePortForSlug(foreignOrg)}/mcp`;
  const explicitUrl = 'http://127.0.0.1:9001/mcp';
  for (const [url, flags] of [[sharedUrl, []], [explicitUrl, ['--proxy-url', explicitUrl]]]) {
    const calls = [];
    const result = await push({
      cwd: `/tmp/op/${org}`, argv: ['--dir', dir, '--request', '42', '-m', 'edit', ...flags],
      fetchImpl: (target, init) => {
        calls.push([target, init.body && JSON.parse(init.body).params.name]);
        return serveForeignOrg(target, init);
      },
    });
    assert.deepEqual(calls, [[url, 'workspace_status']]);
    assert.equal(result.reason, 'request_lookup_failed');
    assert.equal(readState(dir).base, parent);
  }
});
