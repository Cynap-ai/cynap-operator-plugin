import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_DRAIN_KEYS, EXIT_FAILED, EXIT_NOT_DRAINED, exitCodeFor, parseRunArgs, readDeferred, runAutomation, summarizeRun,
} from '../bin/cynap-run.mjs';

// Exactly as the platform evidence reader defines it (the redacted operator read).
const FREE_TEXT_OMITTED = '[customer-authored free text omitted: read it in the Cynap portal]';

const bundle = (status, value, extra = {}) => ({ ok: true, kind: 'bundle',
  run: { status, terminal: !['running', 'dispatched', 'pending'].includes(status), errorClass: null, errorReason: null, executionMs: 5, ...extra },
  summary: value === undefined ? null : { value: FREE_TEXT_OMITTED, valueCounters: value } });

/** A scripted platform: each trigger yields the next run id; each evidence read answers per run id. */
function fakePlatform(runs) {
  const calls = [];
  let triggered = 0;
  const reads = new Map();
  const call = async (name, args) => {
    calls.push({ name, args });
    if (name === 'automation_run_trigger') { triggered += 1; return { ok: true, run_id: `run-${triggered}`, status: 'dispatched' }; }
    const script = runs[Number(args.logId.split('-')[1]) - 1];
    assert.ok(script, `unexpected evidence read for ${args.logId}; drain triggered beyond fixture`);
    const seen = reads.get(args.logId) ?? 0;
    reads.set(args.logId, seen + 1);
    return script[Math.min(seen, script.length - 1)];
  };
  return { call, calls };
}

const clock = () => { let t = 0; return { now: () => t, wait: async (ms) => { t += ms; } }; };
const args = (over = {}) => ({ ...parseRunArgs(['sync', '--until-drained']), ...over });

test('the default drain contract reads only remaining', () => {
  assert.deepEqual(DEFAULT_DRAIN_KEYS, ['remaining']);
  assert.equal(readDeferred({ valueCounters: { rows_deferred: 5 } }), null);
  assert.deepEqual(readDeferred({ valueCounters: { remaining: 5 } }), { key: 'remaining', count: 5 });
});

test('an explicit drain key cannot restore a legacy alias', async () => {
  assert.throws(() => parseRunArgs(['sync', '--until-drained', '--drain-key', 'rows_deferred']),
    (error) => error.code === 'usage' && /remaining/.test(error.message));
  assert.equal(parseRunArgs(['sync', '--drain-key', 'remaining']).drainKey, 'remaining');
  assert.equal(readDeferred({ valueCounters: { rows_deferred: 7 } }, 'rows_deferred'), null);
  const { call, calls } = fakePlatform([[bundle('success', { rows_deferred: 7 })]]);
  const { now, wait } = clock();
  const result = await runAutomation({ args: args({ drainKey: 'rows_deferred' }), call, now, wait });
  assert.equal(result.outcome, 'no_deferred_count');
  assert.equal(calls.filter(({ name }) => name === 'automation_run_trigger').length, 1);
});

test('only a valid whole remaining count can continue or finish a drain', async () => {
  for (const invalid of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, 'patient Jo', undefined]) {
    const valueCounters = invalid === undefined ? {} : { remaining: invalid };
    const { call, calls } = fakePlatform([[bundle('success', valueCounters)]]);
    const { now, wait } = clock();
    const lines = [];
    const result = await runAutomation({ args: args(), call, now, wait, log: (line) => lines.push(line) });
    assert.equal(result.outcome, 'no_deferred_count');
    assert.equal(exitCodeFor(result.outcome), EXIT_NOT_DRAINED);
    assert.equal(calls.filter(({ name }) => name === 'automation_run_trigger').length, 1);
    assert.match(lines[0], /no deferred count/);
    assert.ok(!JSON.stringify({ result, lines }).includes('patient Jo'));
  }
  const { call } = fakePlatform([[bundle('success', { remaining: 4 })], [bundle('success', { remaining: 0 })]]);
  const { now, wait } = clock();
  const drained = await runAutomation({ args: args(), call, now, wait });
  assert.equal(drained.outcome, 'drained');
  assert.deepEqual(drained.iterations.map(({ deferred }) => deferred), [4, 0]);
});

test('legacy drain aliases never trigger an extra run', async () => {
  for (const alias of ['rows_deferred', 'deferred', 'rows_remaining']) {
    const { call, calls } = fakePlatform([[bundle('success', { [alias]: 7 })]]);
    const { now, wait } = clock();
    assert.equal((await runAutomation({ args: args(), call, now, wait })).outcome, 'no_deferred_count');
    assert.equal(calls.filter(({ name }) => name === 'automation_run_trigger').length, 1);
  }
});

test('a withholding receipt stops drain without interpreting a count or changing run status', async () => {
  const { call, calls } = fakePlatform([[
    bundle('success', undefined),
    { ...bundle('success', { remaining: 0 }), resultWithheld: true },
  ]]);
  const { now, wait } = clock();
  const lines = [];
  const result = await runAutomation({ args: args(), call, now, wait, log: (line) => lines.push(line) });
  assert.equal(result.outcome, 'result_withheld');
  assert.equal(exitCodeFor(result.outcome), EXIT_NOT_DRAINED);
  assert.equal(result.iterations[0].status, 'success');
  assert.equal(result.iterations[0].deferred, null);
  assert.match(lines[0], /handler result withheld by policy/);
  assert.equal(calls.filter(({ name }) => name === 'automation_run_trigger').length, 1);
});

test('retrying remains nonterminal even when an evidence projection claims terminal', async () => {
  const { call } = fakePlatform([[bundle('retrying', undefined, { terminal: true }), bundle('success', { remaining: 0 })]]);
  const { now, wait } = clock();
  const result = await runAutomation({ args: parseRunArgs(['sync', '--wait']), call, now, wait });
  assert.equal(result.outcome, 'finished');
  assert.equal(result.iterations[0].status, 'success');
});

test('parseRunArgs: --until-drained implies --wait; caps are bounded; bad input is a usage error', () => {
  const parsed = parseRunArgs(['sync', '--until-drained', '--max-iterations', '5', '--input', '{"month":"2026-09"}']);
  assert.equal(parsed.wait, true);
  assert.equal(parsed.maxIterations, 5);
  assert.deepEqual(parsed.input, { month: '2026-09' });
  assert.throws(() => parseRunArgs(['sync', '--max-iterations', '101']), /1 to 100/);
  assert.throws(() => parseRunArgs(['sync', '--max-minutes', '0']), /1 to 360/);
  assert.throws(() => parseRunArgs(['sync', '--input', '[1]']), /JSON object/);
  assert.throws(() => parseRunArgs(['sync', '--bogus']), /unrecognized argument "--bogus"/);
  assert.throws(() => parseRunArgs(['../x']), /Usage/);
  assert.deepEqual(parseRunArgs(['sync', '--input-file', 'p.json'], { readFile: () => '{"a":1}' }).input, { a: 1 });
});

test('readDeferred reads remaining from valueCounters or an object value, top-level only', () => {
  const redacted = (valueCounters) => ({ value: FREE_TEXT_OMITTED, valueCounters });
  assert.deepEqual(readDeferred(redacted({ remaining: 7 })), { key: 'remaining', count: 7 });
  assert.equal(readDeferred(redacted({ left: 3 }), 'left'), null);
  assert.deepEqual(readDeferred({ value: { remaining: 0 } }), { key: 'remaining', count: 0 });
  assert.equal(readDeferred({ value: FREE_TEXT_OMITTED }), null);
  assert.equal(readDeferred({ value: { metrics: { remaining: 9 } } }), null);
  assert.equal(readDeferred(redacted({ ok: true })), null);
  assert.equal(readDeferred(undefined), null);
});

test('summarizeRun keeps the first error exactly as the platform structured it', () => {
  const summary = summarizeRun(bundle('failure', undefined, { errorClass: 'handler_reported', errorReason: { category: 'handler', code: 'E1' } }));
  assert.equal(summary.ok, false);
  assert.equal(summary.error, '{"category":"handler","code":"E1"}');
});

test('without --wait it dispatches once and returns the run id', async () => {
  const { call, calls } = fakePlatform([]);
  const result = await runAutomation({ args: parseRunArgs(['sync']), call });
  assert.equal(result.outcome, 'dispatched');
  assert.equal(result.iterations[0].runId, 'run-1');
  assert.deepEqual(calls.map((c) => c.name), ['automation_run_trigger']);
});

test('--wait polls until terminal and reports the run', async () => {
  const { call } = fakePlatform([[bundle('running'), bundle('running'), bundle('success', { remaining: 0 })]]);
  const { now, wait } = clock();
  const result = await runAutomation({ args: parseRunArgs(['sync', '--wait']), call, now, wait });
  assert.equal(result.outcome, 'finished');
  assert.equal(result.iterations[0].status, 'success');
  assert.equal(result.iterations[0].deferred, 0);
});

test('--until-drained re-triggers with the same input while rows are deferred, then stops at 0', async () => {
  const { call, calls } = fakePlatform([
    [bundle('success', { remaining: 40 })], [bundle('success', { remaining: 15 })], [bundle('success', { remaining: 0 })],
  ]);
  const { now, wait } = clock();
  const lines = [];
  const result = await runAutomation({ args: args({ input: { month: '2026-09' } }), call, now, wait, log: (l) => lines.push(l) });
  assert.equal(result.outcome, 'drained');
  assert.deepEqual(result.iterations.map((i) => i.deferred), [40, 15, 0]);
  const triggers = calls.filter((c) => c.name === 'automation_run_trigger');
  assert.equal(triggers.length, 3);
  assert.ok(triggers.every((t) => JSON.stringify(t.args.input) === '{"month":"2026-09"}'));
  assert.equal(lines.length, 3, 'one printed summary per iteration');
  assert.match(lines[0], /iteration 1\/20: run run-1 success, 40 deferred \(remaining\)/);
  assert.equal(exitCodeFor('drained'), 0);
});

test('the iteration cap is hard', async () => {
  const runs = Array.from({ length: 10 }, (_, i) => [bundle('success', { remaining: 1000 - i * 10 })]);
  const { call, calls } = fakePlatform(runs);
  const { now, wait } = clock();
  const result = await runAutomation({ args: args({ maxIterations: 3 }), call, now, wait });
  assert.equal(result.outcome, 'iteration_cap');
  assert.equal(calls.filter((c) => c.name === 'automation_run_trigger').length, 3);
  assert.equal(exitCodeFor(result.outcome), EXIT_NOT_DRAINED);
});

test('the wall-time cap stops a run that never finishes', async () => {
  const { call } = fakePlatform([[bundle('running')]]);
  const { now, wait } = clock();
  const result = await runAutomation({ args: args({ maxMinutes: 1 }), call, now, wait });
  assert.equal(result.outcome, 'wall_cap');
  assert.equal(result.iterations[0].status, 'wait_timeout');
});

test('a terminal row with a pending summary can still report backlog and continue the drain', async () => {
  const { call, calls } = fakePlatform([
    [bundle('success'), bundle('success', { remaining: 4 })],
    [bundle('degraded'), bundle('degraded', { remaining: 0 })],
  ]);
  const { now, wait } = clock();
  const result = await runAutomation({ args: args(), call, now, wait });
  assert.equal(result.outcome, 'drained');
  assert.deepEqual(result.iterations.map(({ deferred }) => deferred), [4, 0]);
  assert.deepEqual(calls.filter(({ name }) => name === 'run_evidence_get').map(({ args }) => args.logId),
    ['run-1', 'run-1', 'run-2', 'run-2']);
});

test('a terminal drain run whose summary stays missing stops after a short grace', async () => {
  const { call, calls } = fakePlatform([[bundle('success')]]);
  const { now, wait } = clock();
  const lines = [];
  const result = await runAutomation({ args: args(), call, now, wait, log: (line) => lines.push(line) });
  assert.equal(result.outcome, 'summary_timeout');
  assert.equal(exitCodeFor(result.outcome), EXIT_NOT_DRAINED);
  assert.equal(result.iterations[0].status, 'success');
  assert.ok(now() < 30_000);
  assert.ok(calls.filter(({ name }) => name === 'run_evidence_get').length > 1);
  assert.equal(calls.filter(({ name }) => name === 'automation_run_trigger').length, 1);
  assert.match(lines.at(-1), /summary.*did not appear/);
});

test('the wall-time cap takes precedence over the summary grace', async () => {
  const { call, calls } = fakePlatform([[bundle('success'), bundle('success', { remaining: 0 })]]);
  const { now, wait } = clock();
  const slowFirstRead = async (name, args) => {
    if (name === 'run_evidence_get' && calls.length === 1) await wait(55_000);
    return call(name, args);
  };
  const result = await runAutomation({ args: args({ maxMinutes: 1 }), call: slowFirstRead, now, wait });
  assert.equal(result.outcome, 'wall_cap');
  assert.equal(now(), 60_000);
  assert.equal(calls.filter(({ name }) => name === 'run_evidence_get').length, 1);
});

test('a failed run stops the loop with the error, and no further run is triggered', async () => {
  const { call, calls } = fakePlatform([
    [bundle('success', { remaining: 9 })],
    [bundle('failure', undefined, { errorClass: 'handler_reported', errorReason: { code: 'BOOM' } })],
  ]);
  const { now, wait } = clock();
  const result = await runAutomation({ args: args(), call, now, wait });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.iterations.length, 2);
  assert.equal(result.iterations[1].error, '{"code":"BOOM"}');
  assert.equal(calls.filter((c) => c.name === 'automation_run_trigger').length, 2);
  assert.equal(exitCodeFor('failed'), EXIT_FAILED);
});

test('a degraded run that reports its backlog continues the drain; only a failure stops it', async () => {
  const { call, calls } = fakePlatform([
    [bundle('degraded', { remaining: 30 })], [bundle('degraded', { remaining: 12 })], [bundle('success', { remaining: 0 })],
  ]);
  const { now, wait } = clock();
  const result = await runAutomation({ args: args(), call, now, wait });
  assert.equal(result.outcome, 'drained');
  assert.deepEqual(result.iterations.map((i) => i.status), ['degraded', 'degraded', 'success']);
  assert.equal(calls.filter((c) => c.name === 'automation_run_trigger').length, 3);
});

test('a degraded run with no backlog count, or outside a drain, still stops as failed', async () => {
  const { now, wait } = clock();
  const uncounted = fakePlatform([[bundle('degraded', { rows_hydrated: 5 })], [bundle('success', { remaining: 0 })]]);
  const drain = await runAutomation({ args: args(), call: uncounted.call, now, wait });
  assert.equal(drain.outcome, 'failed');
  assert.equal(uncounted.calls.filter((c) => c.name === 'automation_run_trigger').length, 1);
  const single = fakePlatform([[bundle('degraded', { remaining: 30 })]]);
  const once = await runAutomation({ args: parseRunArgs(['sync', '--wait']), call: single.call, now, wait });
  assert.equal(once.outcome, 'failed');
});

test('two re-triggers that do not shrink the backlog stop as no_progress', async () => {
  const { call } = fakePlatform([[bundle('success', { remaining: 50 })], [bundle('success', { remaining: 50 })], [bundle('success', { remaining: 60 })], [bundle('success', { remaining: 1 })]]);
  const { now, wait } = clock();
  const result = await runAutomation({ args: args(), call, now, wait });
  assert.equal(result.outcome, 'no_progress');
  assert.equal(result.iterations.length, 3);
});

test('a result with no deferred count is reported, not looped on', async () => {
  const { call, calls } = fakePlatform([[bundle('success', { ok: true })]]);
  const { now, wait } = clock();
  const result = await runAutomation({ args: args(), call, now, wait });
  assert.equal(result.outcome, 'no_deferred_count');
  assert.equal(calls.filter((c) => c.name === 'automation_run_trigger').length, 1);
});

test('a nested metrics.remaining is not read: the run stops as no_deferred_count, not drained', async () => {
  const nested = { ...bundle('success', { ok: true }), summary: { value: FREE_TEXT_OMITTED } };
  const { call, calls } = fakePlatform([[nested]]);
  const { now, wait } = clock();
  const result = await runAutomation({ args: args(), call, now, wait });
  assert.equal(result.outcome, 'no_deferred_count');
  assert.equal(exitCodeFor(result.outcome), EXIT_NOT_DRAINED);
  assert.equal(calls.filter((c) => c.name === 'automation_run_trigger').length, 1);
});

test('a refused trigger throws its code; a run row that lags the dispatch is retried', async () => {
  await assert.rejects(runAutomation({ args: parseRunArgs(['sync', '--wait']),
    call: async () => ({ ok: false, code: 'input_invalid', message: 'required_run_parameter:safety_confirmation' }) }),
  (error) => error.code === 'input_invalid' && /safety_confirmation/.test(error.message));
  let reads = 0;
  const call = async (name) => {
    if (name === 'automation_run_trigger') return { ok: true, run_id: 'run-1' };
    reads += 1;
    return reads === 1 ? { ok: false, code: 'run_not_found' } : bundle('success', {});
  };
  const { now, wait } = clock();
  const result = await runAutomation({ args: parseRunArgs(['sync', '--wait']), call, now, wait });
  assert.equal(result.outcome, 'finished');
  assert.equal(reads, 2);
});
