// /cynap-activate: arg parsing, its closed output, and how it reads the chain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseActivateArgs } from '../bin/cynap-activate.mjs';
import { describeReady, readinessOf } from '../lib/activation-readiness.mjs';
import { activatedOnChain } from '../lib/activation-run-client.mjs';

const SHA = 'c'.repeat(64);

test('parseActivateArgs: one sha, with optional --json and --auto', () => {
  assert.deepEqual(parseActivateArgs([SHA]), { commitSha: SHA, json: false, auto: false });
  assert.deepEqual(parseActivateArgs([SHA, '--json']), { commitSha: SHA, json: true, auto: false });
  assert.deepEqual(parseActivateArgs(['--auto', SHA]), { commitSha: SHA, json: false, auto: true });
});

test('parseActivateArgs: --through takes one sha and names the same activation', () => {
  assert.deepEqual(parseActivateArgs(['--through', SHA]), { commitSha: SHA, json: false, auto: false });
  assert.deepEqual(parseActivateArgs(['--json', '--through', SHA.toUpperCase()]), { commitSha: SHA, json: true, auto: false });
  for (const argv of [['--through', SHA, '--reconcile'], ['--through', SHA, '--auto'], ['--through'], ['--through', 'abc'], ['--through', SHA, SHA], ['--through', SHA, '--through', SHA]]) {
    assert.throws(() => parseActivateArgs(argv), /Usage: cynap-activate\.mjs/);
  }
});

test('parseActivateArgs: refuses unknown flags, duplicates and a missing sha', () => {
  for (const argv of [[], ['--reconcile'], [SHA, '--reconcile'], [SHA, '--force'], [SHA, '--json', '--json'], [SHA, SHA]]) {
    assert.throws(() => parseActivateArgs(argv), /Usage: cynap-activate\.mjs/);
  }
});

test('activation output uses the same closed disclosure for progress and JSON', async () => {
  const { operatorEffectOutput } = await import('../lib/effect-disclosure.mjs');
  const { formatRefusal } = await import('../lib/format-refusal.mjs');
  const hostile = { ok: false, code: 'preview_ack_required', message: 'private-recipient',
    effects: ['private-recipient'], sample: [{ body: 'private-recipient' }], acknowledgements: ['private-recipient'],
    effectKinds: [{ kind: 'message', count: 1, target: 'private-recipient' }, { kind: 'private-recipient', count: 1 }],
    next_action: { kind: 'step_up_and_activate', reason: 'private-recipient' } };
  const projected = operatorEffectOutput(hostile);
  assert.deepEqual(projected.effectKinds, [{ kind: 'message', count: 1 }]);
  assert.ok(!JSON.stringify(projected).includes('private-recipient'));
  for (const command of ['cynap-preview', 'cynap-activate']) {
    assert.ok(!formatRefusal(hostile, { command }).includes('private-recipient'));
  }
});

test('a free-text activation error reaches the user instead of request_refused', async () => {
  const { operatorEffectOutput } = await import('../lib/effect-disclosure.mjs');
  const { formatRefusal } = await import('../lib/format-refusal.mjs');
  const failed = { ok: false, code: 'HTTP 403', message: 'private-recipient' };
  const safe = operatorEffectOutput(failed);
  assert.equal(safe.detail, 'HTTP 403');
  assert.ok(!JSON.stringify(safe).includes('private-recipient'));
  const text = formatRefusal(failed, { command: 'cynap-activate' });
  assert.match(text, /cynap-activate: HTTP 403/);
  assert.ok(!text.includes('request_refused'));
  assert.ok(!text.includes('private-recipient'));
  // identifier codes keep their existing path; control characters and length are bounded
  assert.equal(operatorEffectOutput({ ok: false, code: 'plugin_outdated' }).detail, undefined);
  const long = operatorEffectOutput({ ok: false, code: `bad\u0007\nthing ${'x'.repeat(500)}` });
  assert.equal(long.detail.length <= 200, true);
  assert.ok(!/[\u0000-\u001f]/.test(long.detail));
});

test('an error thrown before any refusal names its cause instead of a bare activation_failed', async () => {
  const { describeActivateCrash } = await import('../bin/cynap-activate.mjs');
  assert.equal(describeActivateCrash(new Error('preview request does not match the commit')),
    'cynap-activate: failed (activation_failed): preview request does not match the commit\n');
  const long = describeActivateCrash(new Error(`bad\u0007\nthing ${'x'.repeat(500)}`));
  assert.ok(!/[\u0000-\u0009\u000b-\u001f]/.test(long) && long.length < 260);
  assert.equal(describeActivateCrash(new Error('a\u0085b\u202ec\u2066d')), 'cynap-activate: failed (activation_failed): a b c d\n');
  assert.equal(describeActivateCrash(new Error('')), 'cynap-activate: failed (activation_failed)\n');
  const tls = new TypeError('fetch failed', { cause: { code: 'CERT_HAS_EXPIRED' } });
  assert.equal(describeActivateCrash(tls),
    'cynap-activate: failed (activation_failed): fetch failed (CERT_HAS_EXPIRED)\n');
});

// ── success is read from the chain, readiness from the marker ──

const B = 'b'.repeat(64);

test('activatedOnChain: the live ref is C, or C is an activated ancestor, and C is not the claimed head', () => {
  assert.equal(activatedOnChain({ base_ref: { kind: 'commit', value: SHA } }, SHA), true);
  assert.equal(activatedOnChain({ base_ref: { kind: 'commit', value: B },
    recent: [{ sha: B, outcome: 'activated' }, { sha: SHA, outcome: 'activated' }] }, SHA), true);
  assert.equal(activatedOnChain({ base_ref: { kind: 'commit', value: B }, recent: [{ sha: SHA, outcome: 'orphaned' }] }, SHA), false);
  assert.equal(activatedOnChain({ base_ref: { kind: 'commit', value: SHA }, head_state: { activating: SHA } }, SHA), false);
  // The deleted live_digest inference: a live digest equal to C proves nothing.
  assert.equal(activatedOnChain({ live_digest: SHA, base_ref: { kind: 'digest', value: SHA } }, SHA), false);
});

test('readinessOf: only the marker for C says ready; an older server or another commit is unknown', () => {
  assert.equal(readinessOf({ readiness: { commit_sha: SHA, state: 'yes' } }, SHA), 'yes');
  assert.equal(readinessOf({ readiness: { commit_sha: SHA, state: 'projecting' } }, SHA), 'projecting');
  assert.equal(readinessOf({ readiness: { commit_sha: SHA, state: 'failed' } }, SHA), 'failed');
  assert.equal(readinessOf({}, SHA), 'unknown'); // older server: no field
  assert.equal(readinessOf({ readiness: null }, SHA), 'unknown');
  assert.equal(readinessOf({ readiness: { commit_sha: B, state: 'yes' } }, SHA), 'unknown');
  assert.equal(describeReady('unknown'), 'ready: unknown');
});

