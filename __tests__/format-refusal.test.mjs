import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPreviewFailure, formatRefusal, PLUGIN_OUTDATED_EXIT_CODE, unwrapToolEnvelope } from '../lib/format-refusal.mjs';
import { operatorEffectOutput } from '../lib/effect-disclosure.mjs';

test('plugin version refusal includes installed, minimum, update commands and optional message', () => {
  const text = formatRefusal({ ok: false, code: 'plugin_outdated', installed: '0.19.1', minimum: '0.19.2',
    message: 'A newer build is required.', update: ['claude plugin update x', '/reload-plugins'] }, { command: 'cynap-pull' });
  assert.match(text, /cynap-pull: plugin outdated: installed 0\.19\.1, server requires ≥ 0\.19\.2/);
  assert.match(text, /A newer build is required\. Update: claude plugin update x \/reload-plugins\. Then re-run this command/);
  assert.equal(PLUGIN_OUTDATED_EXIT_CODE, 2);
});

test('top-level effect paths, validation run and next action survive formatting', () => {
  const text = formatRefusal({ reason: 'commit_spans_irreversible_effects', message: 'Split the commit',
    effects: ['schema', 'handler:a'], paths: [{ path: 'context/schema.json', class: 'schema' }],
    validationRunId: 'run-1', next_action: { command: '/cynap-pull', reason: 'tip moved' } });
  assert.match(text, /context\/schema\.json \(schema\)/);
  assert.match(text, /effects: schema, handler:a/);
  assert.match(text, /validation run: run-1/);
  assert.match(text, /next: \/cynap-pull\n  tip moved/);
});

test('preview admission and proof refusals give the operator a concrete route', () => {
  assert.match(formatRefusal({ code: 'preview_unavailable' }), /chain stays blocked.*check \/cynap-status/);
});

// The next step comes from the server's resolver, printed once; the plugin invents none.
test('a refusal prints the server next step once, with its command, and nothing of its own', () => {
  const sha = 'a'.repeat(64);
  const line = 'Next step (you): Run /cynap-preview for the automation at this commit, then ask the Owner to approve again.';
  const text = formatRefusal({ ok: false, code: 'handler_unproven', message: `No pass preview stands.\n${line}`,
    next_action: { owner: 'operator', retryable: false, reason: line.slice('Next step (you): '.length), command: `/cynap-preview a1 ${sha}` } });
  assert.equal(text.split(line).length - 1, 1);
  assert.match(text, new RegExp(`next: /cynap-preview a1 ${sha}`));
  assert.doesNotMatch(formatRefusal({ code: 'handler_unproven', next_action: { owner: 'operator', reason: 'r' } }), /<automation-id>/);
});

test('a guard throw keeps its server line through the formatter', () => {
  const text = formatRefusal({ ok: false, code: 'release_halted',
    message: "release_halted: Tool 'x' is paused while new work is halted\nNext step (Cynap): Wait until Cynap lifts the halt on new work, then retry the same call; nothing in it needs to change." });
  assert.match(text, /Next step \(Cynap\): Wait until Cynap lifts the halt/);
});

test('tool decoder unwraps JSON-RPC and SSE text from the activation proxy', () => {
  const envelope = { result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'checks_uncovered_path', message: 'Missing a check' }) }] } };
  assert.deepEqual(unwrapToolEnvelope(JSON.stringify(envelope)), { ok: false, code: 'checks_uncovered_path', message: 'Missing a check' });
  assert.deepEqual(unwrapToolEnvelope(`event: message\ndata: ${JSON.stringify(envelope)}\n\n`),
    { ok: false, code: 'checks_uncovered_path', message: 'Missing a check' });
});

test('formatRefusal tolerates non-array paths/forbidden/refusals and prints uncovered_paths', () => {
  const text = formatRefusal({ ok: false, code: 'x', message: 'm', paths: 'nope', forbidden: {}, refusals: null,
    uncovered_paths: ['a.json', 'b.json'] });
  assert.match(text, /uncovered_paths: a\.json, b\.json/);
});

// An activation refusal names its code and upstream cause, and never prints prose.
test('cynap-activate refusal names the code and failureCode instead of request_refused', () => {
  const text = formatRefusal({ ok: false, code: 'automatic_grant_refused', failureCode: 'schema_plan_unavailable',
    message: 'private upstream body' }, { command: 'cynap-activate' });
  assert.match(text, /^cynap-activate: automatic_grant_refused \(schema_plan_unavailable\): request refused/);
  assert.doesNotMatch(text, /request_refused|private upstream body/);
  assert.match(formatRefusal({ ok: false, code: 'http_400' }, { command: 'cynap-activate' }), /^cynap-activate: http_400: request refused/);
});

test('cynap-activate names the preview as the next step when the refusal reports handler_preview_required', () => {
  const sha = 'a'.repeat(64);
  const text = formatRefusal({ ok: false, code: 'automatic_grant_refused', failureCode: 'handler_preview_required',
    next_action: { owner: 'operator', retryable: false, reason: 'Run /cynap-preview for the automation at this commit.', command: `/cynap-preview a1 ${sha}` } },
  { command: 'cynap-activate' });
  assert.match(text, /^cynap-activate: automatic_grant_refused \(handler_preview_required\): no passing preview/);
  assert.match(text, new RegExp(`next: /cynap-preview a1 ${sha}`));
});

test('a recorded activation failure names the code and reason', () => {
  const text = formatRefusal({ ok: false, code: 'activation_failed', commit_sha: 'a'.repeat(64),
    failure_code: 'preview_ack_required', failure_message: 'acknowledge the\nno-preview notice' }, { command: 'cynap-activate' });
  assert.match(text, /^cynap-activate: activation_failed: the activation ran and was refused: preview_ack_required \(acknowledge the no-preview notice\)/);
  assert.doesNotMatch(text, /timed out/);
});

test('a long activation refusal keeps its remedy past 200 characters', () => {
  const prefix = "native route 'openai/gpt-5.5' cannot run: the flow 'support' uses model 'acme/text-only', which has no native input capacity. ";
  const remedy = `Set the flow model to one of: ${Array.from({ length: 30 }, (_, i) => `provider/native-model-${i}`).join(', ')}.`;
  const message = `${prefix}\n${remedy}`;
  const projected = operatorEffectOutput({ ok: false, code: 'activation_failed', commit_sha: 'a'.repeat(64),
    failure_code: 'native_input_capacity_unavailable', failure_message: message });
  assert.equal(projected.failure_message, `${prefix} ${remedy}`);
  assert.ok(projected.failure_message.length > 600);
  const text = formatRefusal(projected, { command: 'cynap-activate' });
  assert.ok(text.includes(remedy));
  const capped = operatorEffectOutput({ ok: false, code: 'activation_failed', failure_code: 'x', failure_message: 'y'.repeat(2500) });
  assert.equal(capped.failure_message.length, 2000);
});

// A preview failure prints the closed facts of the status read, never "withheld" and never error text.
test('a capture_tool_failed verdict prints the code and whether the baseline failed too', () => {
  const text = formatRefusal({ status: 'fail', failureCode: 'capture_tool_failed', baselineOutcome: 'failed',
    error: 'GET https://openapi.writeupp.com/patients/123 -> 429', message: 'private body' }, { command: 'cynap-preview' });
  assert.match(text, /^cynap-preview: capture_tool_failed: a tool call failed during preview/);
  assert.match(text, /\n  baseline: failed too .*may not come from your commit/);
  assert.doesNotMatch(text, /withheld|writeupp|patients|private body/);
});

// A vendor's 429 or 5xx is a retry, with the failing call still named.
test('a preview_egress_unavailable verdict says to retry and names the failing call', () => {
  const text = formatPreviewFailure(operatorEffectOutput({ status: 'fail', failureCode: 'preview_egress_unavailable',
    candidateFaults: [{ code: 'tool_error:sandbox_http_egress:result_error' }, { code: 'upstream_transient:sandbox_http_egress' }] }));
  assert.match(text, /^preview_egress_unavailable: a vendor answered a read with 429 or a 5xx.*Retry the preview/);
  assert.match(text, /\n  faults: tool_error:sandbox_http_egress:result_error, upstream_transient:sandbox_http_egress/);
});

// A baseline run that succeeded with an unusable effect record is never "failed too".
test('a diff_unavailable baseline prints that it succeeded, never that it failed too', () => {
  const text = formatPreviewFailure(operatorEffectOutput({ status: 'fail', failureCode: 'capture_tool_failed', baselineOutcome: 'diff_unavailable' }));
  assert.match(text, /\n  baseline: succeeded on its own copy, but its effects could not be compared with yours/);
  assert.doesNotMatch(text, /failed too/);
});

test('grant refusals explain the retry policy without attributing failure to the handler', () => {
  for (const [failureCode, remedy] of [
    ['capability_not_granted', /Retry after the founder grants the capability/],
    ['run_trust_unreadable', /Retry the preview/],
  ]) {
    const text = formatPreviewFailure(operatorEffectOutput({
      status: 'fail', failureCode, baselineOutcome: 'succeeded', operatorText: 'private detail',
    }));
    assert.ok(text.startsWith(`${failureCode}: `));
    assert.match(text, /The handler was not run/);
    assert.match(text, remedy);
    assert.doesNotMatch(text, /look at what your commit changed|private detail/);
  }
});

test('a handler_runtime_error verdict prints the failure location and the baseline result', () => {
  const text = formatPreviewFailure(operatorEffectOutput({ status: 'fail', failureCode: 'handler_runtime_error',
    failureLocation: { errorName: 'TypeError', site: 'handler.js:4:9' }, baselineOutcome: 'succeeded' }));
  assert.equal(text, [
    'handler_runtime_error: the candidate handler threw; fix it at the location below and preview again',
    '  failureLocation: TypeError at handler.js:4:9',
    '  baseline: succeeded on its own copy, so look at what your commit changed',
  ].join('\n'));
});

test('a handler throw explains how to locate the error without printing handler text', () => {
  const output = formatPreviewFailure(operatorEffectOutput({ status: 'fail', failureCode: 'handler_runtime_error',
    failureLocation: { errorName: 'Error', site: 'handler.js:15:15', fault: { reason: 'handler_throw' },
      message: 'Private appointment' } }));
  assert.match(output, /The handler threw an exception at handler\.js:15:15 in the compiled bundle\./);
  assert.doesNotMatch(output, /Private appointment/);
});

test('a rejected tool call prints its fault, then the Build Facts matched to it, after the code', () => {
  const text = formatPreviewFailure(operatorEffectOutput({ status: 'fail', failureCode: 'handler_runtime_error',
    failureLocation: { errorName: 'Error', site: 'handler.js:7:3',
      fault: { reason: 'tool_error', callIndex: 0, tool: 'knowledge.advancedQuery', rejectionCode: 'READ_TOO_LARGE' } },
    buildFacts: [{ id: 'fact:advanced-query-page-by-row-width', rule: 'Both ceilings reject it as READ_TOO_LARGE.', remedy: 'Page with a smaller explicit limit.' }] }));
  assert.equal(text, [
    'handler_runtime_error: the candidate handler threw; fix it at the location below and preview again',
    '  failureLocation: Error at handler.js:7:3',
    '  fault: tool_error in knowledge.advancedQuery (READ_TOO_LARGE)',
    '  build fact [fact:advanced-query-page-by-row-width]: Both ceilings reject it as READ_TOO_LARGE.',
    '    fix: Page with a smaller explicit limit.',
  ].join('\n'));
});

test('a fault rejection code outside the closed set, and a fact without a valid id, are dropped', () => {
  const safe = operatorEffectOutput({ status: 'fail', failureCode: 'handler_runtime_error',
    failureLocation: { errorName: 'Error', fault: { reason: 'tool_error', rejectionCode: 'PATIENT_JO' } },
    buildFacts: [{ id: 'patient Jo', rule: 'x' }, { id: 'fact:ok', rule: 'line\u0007one', remedy: null }] });
  assert.deepEqual(safe.failureLocation, { errorName: 'Error', fault: { reason: 'tool_error' } });
  assert.deepEqual(safe.buildFacts, [{ id: 'fact:ok', rule: 'line one', remedy: null }]);
});

test('a first promotion says there was no baseline to compare with', () => {
  assert.match(formatPreviewFailure({ failureCode: 'preview_timeout', baselineOutcome: 'not_dispatched' }),
    /^preview_timeout\n  baseline: not run \(no accepted version/);
});

test('a hostile failure location or baseline value never reaches the printed facts', () => {
  const safe = operatorEffectOutput({ status: 'fail', failureCode: 'handler_runtime_error', baselineOutcome: 'failed; patient Jo',
    failureLocation: { errorName: 'TypeError: patient Jo', site: 'handler.js:4:9 patient Jo', message: 'patient Jo' } });
  assert.equal(safe.failureLocation, undefined);
  assert.equal(safe.baselineOutcome, undefined);
  assert.doesNotMatch(formatPreviewFailure(safe), /patient Jo/);
  const siteOnly = operatorEffectOutput({ failureLocation: { errorName: 'RangeError', site: 'handler.js:4:9 patient Jo' } });
  assert.deepEqual(siteOnly.failureLocation, { errorName: 'RangeError' });
});

test('an activation result with a fail status is not formatted as a preview failure', () => {
  const text = formatRefusal({ ok: false, status: 'fail', code: 'not_connected' }, { command: 'cynap-activate' });
  assert.match(text, /^cynap-activate: not_connected: no operator credential/);
});

test('preview_running without the running attempt\'s details still states the rule', () => {
  assert.match(formatRefusal({ code: 'preview_running' }, { command: 'cynap-preview' }),
    /^cynap-preview: preview_running: an org runs one preview at a time, and another preview is still running\./);
  assert.match(formatRefusal({ code: 'preview_running', previewId: 'p1' }, { command: 'cynap-preview' }),
    /attempt p1 is still running\. Wait for its verdict with \/cynap-preview status p1/);
});

test('a frozen workspace refusal points the agent at the runbook decision tree', () => {
  const text = formatRefusal({ ok: false, code: 'workspace_writes_frozen' }, { command: 'cynap-push' });
  assert.match(text, /Next step \(Cynap\):/);
  assert.match(text, /next: read-only diagnosis, then draft the platform-admin request from the "Frozen handler activation: decision tree" section of the workspace-activation-incomplete runbook/);
  assert.match(text, /do not retry or re-activate/);
});


test('host refusal carries the known field/index without exposing rejected declarations', () => {
  const raw = { ok: false, code: 'host_shape_invalid', field: 'execution.http_allowlist', index: 2,
    message: 'private host', requested: ['private.example.com'] };
  const safe = operatorEffectOutput(raw);
  assert.equal(safe.field, 'execution.http_allowlist');
  assert.equal(safe.index, 2);
  assert.equal(safe.requested, undefined);
  assert.match(formatRefusal(safe, { command: 'cynap-activate' }), /host_shape_invalid: execution\.http_allowlist\[2\]/);
  for (const command of ['cynap-push', 'cynap-checks']) {
    assert.match(formatRefusal({ errors: [{ code: raw.code, path: 'automations/job.json',
      field: raw.field, index: raw.index, message: 'execution.http_allowlist[2]: wildcards are not allowed' }] }, { command }),
      /\[host_shape_invalid\].*execution\.http_allowlist\[2\]/);
  }
});

test('a refusal an Owner resolves names the Owner and the exact Changes link', () => {
  const sha = 'a'.repeat(64);
  const link = `https://cynap.ai/cynap-e2e/changes?through=${sha}`;
  for (const code of ['owner_seat_required', 'request_owner_consent_required']) {
    const text = formatRefusal({ ok: false, code, commit_sha: sha, changes_url: link }, { command: 'cynap-activate' });
    assert.ok(text.startsWith(`cynap-activate: ${code}: `));
    assert.ok(text.includes(`next: ask an Owner to approve at ${link}, then run /cynap-activate again to follow it`));
  }
});

test('a Changes link outside cynap.ai or with extra parameters never reaches the output', () => {
  const sha = 'b'.repeat(64);
  const keep = operatorEffectOutput({ ok: false, code: 'owner_seat_required', changes_url: `https://cynap.ai/cynap-e2e/changes?through=${sha}&x=1` });
  assert.equal(keep.changes_url, `https://cynap.ai/cynap-e2e/changes?through=${sha}`);
  assert.equal(operatorEffectOutput({ ok: false, code: 'owner_seat_required', changes_url: 'https://evil.example/cynap-e2e/changes' }).changes_url, undefined);
});
