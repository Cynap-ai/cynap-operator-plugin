import { cleanText, operatorEffectOutput } from './effect-disclosure.mjs';
import { OWNER_ONLY_REASON_TEXT } from './owner-only-changes.generated.mjs';
import { PREVIEW_NEVER_RAN_TEXT } from './preview-contract.generated.mjs';
import { SURFACE_REFUSAL_DOCS, WORKSPACE_REFUSAL_DOCS } from './surface-contract.generated.mjs';
// Shared operator-facing refusal text. Exit 2 means the installed plugin is too old.
export const PLUGIN_OUTDATED_EXIT_CODE = 2;

export function unwrapToolEnvelope(value) {
  if (typeof value === 'string') {
    const candidates = [value, ...value.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim())];
    for (const candidate of candidates.reverse()) {
      try { return unwrapToolEnvelope(JSON.parse(candidate)); } catch { /* inspect the next envelope */ }
    }
    return { ok: false, code: 'tool_error', message: value };
  }
  if (value?.error) return { ok: false, code: value.error.code ?? 'rpc_error', message: value.error.message ?? String(value.error) };
  const result = value?.result?.content || value?.result?.structuredContent ? value.result : value;
  if (result?.structuredContent) return result.structuredContent;
  const content = result?.content?.find?.((item) => typeof item.text === 'string')?.text;
  if (content) {
    try { return JSON.parse(content); } catch { return { ok: false, code: 'tool_error', message: content }; }
  }
  return result;
}

// A preview verdict, not a surface-build refusal: the code, then the closed facts the status
// read carries — where the candidate threw and how the baseline (the accepted code) ended. Never error text.
const PREVIEW_FAILURE_HINTS = Object.freeze({
  ...PREVIEW_NEVER_RAN_TEXT,
  capability_not_granted: 'the Org does not hold the capability grant declared by this handler. The handler was not run. Retry after the founder grants the capability.',
  private_result_requires_locked_org: 'this action returns a private answer, which needs the locked network. The handler was not run. Cynap moves workspaces to the locked network. Ask Cynap; do not retry.',
  run_trust_unreadable: 'the platform could not read the capability grant. The handler was not run. Retry the preview.',
  capture_tool_failed: 'a tool call failed during preview: a write, a captured call, a read with no usable answer, or a 4xx read with no matching baseline read. Inspect the recorded fault and preview the revised handler. If the baseline did not finish, retry the preview.',
  preview_egress_unavailable: 'a vendor answered a read with 429 or a 5xx, or the preview network path was unavailable before the run started. Retry the preview. If it repeats, check the call, or use a preview input that does not make it.',
  tool_not_allowed: 'the preview refused a tool call. Check the tool and source location below when available.',
  handler_runtime_error: 'the candidate handler threw; fix it at the location below and preview again',
});
const PREVIEW_BASELINE_TEXT = Object.freeze({
  failed: 'failed too (the accepted code, on its own copy), so this failure may not come from your commit',
  succeeded: 'succeeded on its own copy, so look at what your commit changed',
  diff_unavailable: 'succeeded on its own copy, but its effects could not be compared with yours, so look at what your commit changed',
  not_dispatched: 'not run (no accepted version of this handler to compare with)',
});

// Why a preview did not start, with the step that can change it. Nothing ran and nothing was activated in any of them.
const PREVIEW_START_REFUSALS = Object.freeze({
  preview_daily_cap: 'this Org used all its previews for the day',
  preview_queue_full: 'ten previews are already waiting in this Org. Run the same command again once some have finished.',
  preview_start_failed: 'the platform could not start the preview, and the handler did not run. Run the same command again.',
  preview_register_failed: 'the platform could not record the preview. Run the same command again; if it repeats, report the commit SHA to Cynap.',
  preview_expired: 'the result of an earlier attempt has expired. Run the same command again to start a new one.',
  preview_superseded: 'a newer attempt or commit replaced this one. Check /cynap-status, then run the command for the pending commit.',
  preview_entrypoint_unsupported: 'only a code_execution handler can be previewed. Fix the handler config in a new commit.',
  preview_input_missing: 'the preview input of this handler, or a table it needs, is missing or unreadable. Fix it in a new commit.',
  handler_source_missing: 'the commit holds no source for this handler. Fix it in a new commit.',
  bundle_invalid: 'the handler source is not a valid handler. Run /cynap-checks, then fix it in a new commit.',
  code_execution_unavailable: 'code execution is not available to this Org right now. Retry later; if it repeats, report the commit SHA to Cynap.',
});
function formatPreviewStartRefusal(code, safe) {
  const reset = code !== 'preview_daily_cap' ? ''
    : safe.resets_at ? `. The next one frees up at ${safe.resets_at}; run the same command again then.`
    : '. Run the same command again later.';
  return `${code}: ${PREVIEW_START_REFUSALS[code]}${reset}`;
}

// One preview runs per org at a time; the refusal names the attempt to wait for.
function formatPreviewRunning(safe) {
  const rule = 'preview_running: an org runs one preview at a time, and';
  const queueHint = ' Update the plugin to queue another preview.';
  const id = safe.previewId ?? safe.attemptId;
  if (!id) return `${rule} another preview is still running. Wait for its verdict, then preview again.${queueHint}`;
  const about = [safe.automationId ? `automation ${safe.automationId}` : null, safe.startedAt ? `started ${safe.startedAt}` : null].filter(Boolean);
  return `${rule} attempt ${id}${about.length ? ` (${about.join(', ')})` : ''} is still running. Wait for its verdict with /cynap-preview status ${id}, then preview again.${queueHint}`;
}

export function formatPreviewFailure(safe) {
  const code = safe?.failureCode ?? safe?.code ?? 'preview_failed';
  const headline = Object.hasOwn(PREVIEW_FAILURE_HINTS, code) ? `${code}: ${PREVIEW_FAILURE_HINTS[code]}` : code;
  if (['capability_not_granted', 'private_result_requires_locked_org', 'run_trust_unreadable'].includes(code)) return headline;
  // The handler never ran, so there is no fault and no baseline to report.
  if (Object.hasOwn(PREVIEW_NEVER_RAN_TEXT, code)) {
    const slots = Array.isArray(safe?.dispatchBlockedOn) ? safe.dispatchBlockedOn : [];
    return slots.length > 0 ? `${headline}\n  blocked on: ${slots.join(', ')}` : headline;
  }
  const lines = [headline];
  const at = safe?.failureLocation;
  if (at?.errorName) lines.push(`  failureLocation: ${at.errorName}${at.site ? ` at ${at.site}` : ''}`);
  const fault = at?.fault;
  if (fault?.reason) {
    lines.push(`  fault: ${fault.reason}${fault.tool ? ` in ${fault.tool}` : ''}${fault.rejectionCode ? ` (${fault.rejectionCode})` : ''}`);
  }
  // the failing tool call's cause, as HandlerFault codes.
  const faults = Array.isArray(safe?.candidateFaults) ? safe.candidateFaults.map((fault) => fault?.code).filter(Boolean) : [];
  if (faults.length > 0) lines.push(`  faults: ${faults.join(', ')}`);
  if (fault?.reason === 'handler_throw') {
    const location = at.site ? ` at ${at.site} in the compiled bundle` : '';
    lines.push(`  The handler threw an exception${location}. Inspect the throw and the preview fixture inputs.`);
  }
  const baseline = Object.hasOwn(PREVIEW_BASELINE_TEXT, safe?.baselineOutcome ?? '') ? PREVIEW_BASELINE_TEXT[safe.baselineOutcome] : null;
  if (baseline) lines.push(`  baseline: ${baseline}`);
  if (safe?.baselineAlsoFailed === true) lines.push('  baseline: the same tool call failed on the accepted code too, so its cause may predate your commit');
  // The Build Facts matched to this failure, after the code. Advice, never the verdict.
  for (const fact of Array.isArray(safe?.buildFacts) ? safe.buildFacts : []) {
    lines.push(`  build fact [${fact.id}]: ${fact.rule}`);
    if (fact.remedy) lines.push(`    fix: ${fact.remedy}`);
  }
  return lines.join('\n');
}

// The surface refusal meanings come from the builder's one owner, through the generated module.
export const SURFACE_REFUSAL_MESSAGES = Object.freeze(
  Object.fromEntries(Object.entries(SURFACE_REFUSAL_DOCS).map(([code, doc]) => [code, doc.meaning]))
);

// What an agent that meets a frozen chain is told to do. The plugin ships outside the repo, so it names the
// runbook section, never a repository path.
export const FROZEN_CHAIN_RUNBOOK = 'the "Frozen handler activation: decision tree" section of the workspace-activation-incomplete runbook';
export const FROZEN_CHAIN_NEXT_STEP = `read-only diagnosis, then draft the platform-admin request from ${FROZEN_CHAIN_RUNBOOK}; do not retry or re-activate`;

const REFUSAL_ACTOR_TEXT = Object.freeze({ operator: 'you', approver: 'an Owner, an Admin or a person given Approve changes', owner: 'the Owner', platform: 'Cynap' });

export function refusalErrors(refusal) {
  const errors = refusal?.run?.errors ?? refusal?.errors;
  return Array.isArray(errors) ? errors : [];
}

export function refusalRunId(refusal) {
  const id = refusal?.run?.id ?? refusal?.id;
  return typeof id === 'string' ? id : null;
}

export function formatValidationErrors(errors) {
  const lines = errors.slice(0, 50).map((finding) => {
    const at = finding.path ? `${finding.path}${finding.line ? `:${finding.line}` : ''}: ` : '';
    return `  ${finding.code ? `[${finding.code}] ` : ''}${at}${finding.message}`;
  });
  if (errors.length > 50) lines.push(`  … ${errors.length - 50} more`);
  return lines.join('\n');
}

function formatEntry(entry) {
  if (typeof entry === 'string') return `  ${entry}`;
  if (!entry?.path) return null;
  return `  ${entry.path}${entry.class ? ` (${entry.class})` : entry.kind ? ` (${entry.kind})` : ''}${entry.entrance ? ` — entrance: ${entry.entrance}` : ''}`;
}

export function formatRefusalDetails(refusal) {
  if (!refusal || typeof refusal !== 'object') return '';
  const lines = [];
  for (const entry of ['paths', 'forbidden', 'refusals'].flatMap((key) => (Array.isArray(refusal[key]) ? refusal[key] : []))) {
    const line = formatEntry(entry);
    if (line) lines.push(line);
  }
  if (Array.isArray(refusal.paths) && refusal.total > refusal.paths.length) lines.push(`  … ${refusal.total - refusal.paths.length} more`);
  for (const key of ['gate_change_paths', 'other_paths', 'uncovered_paths']) {
    if (Array.isArray(refusal[key])) lines.push(`  ${key}: ${refusal[key].join(', ')}`);
  }
  if (Array.isArray(refusal.effects)) lines.push(`  effects: ${refusal.effects.join(', ')}`);
  if (Array.isArray(refusal.schema_deltas)) lines.push(...refusal.schema_deltas.map((delta) => `  ${delta}`));
  return lines.join('\n');
}

export function formatSurfaceRefusal(result) {
  const findings = result.findings ?? result.result?.findings ?? [];
  const lines = findings.slice(0, 20).map((finding) => {
    const where = finding.file ? `${finding.file}${finding.line ? `:${finding.line}${finding.column ? `:${finding.column}` : ''}` : ''}: ` : '';
    return `  ${where}${finding.message} [${finding.rule}]`;
  });
  if (findings.length > 20) lines.push(`  … ${findings.length - 20} more`);
  if (result.hint) lines.push(`Fix: ${result.hint}`);
  if (result.retryable) lines.push('This is retryable — re-run /cynap-push.');
  return lines.join('\n');
}

/**
 * The server's next step. With an `owner` it is the resolver's line, printed once
 * (`shown` is the text already printed, which carries the server's own copy of the line).
 */
export function formatNextAction(action, shown = '') {
  if (!action) return '';
  if (typeof action === 'string') return `next: ${action}`;
  const command = action.command ?? action.next_action;
  const reason = action.reason ?? action.message;
  const commandLine = command ? `next: ${command}` : '';
  if (!Object.hasOwn(REFUSAL_ACTOR_TEXT, action.owner)) {
    return [commandLine, reason ? `  ${reason}` : ''].filter(Boolean).join('\n');
  }
  const line = reason ? `Next step (${REFUSAL_ACTOR_TEXT[action.owner]}): ${reason}` : '';
  return [shown.includes(line) ? '' : line, commandLine].filter(Boolean).join('\n');
}

// What the activation proxy's refusal codes mean, with the next step. Nothing was activated in any of them.
const ACTIVATION_REFUSALS = {
  activation_failed: 'the activation request failed. Check /cynap-status before retrying.',
  not_connected: 'no operator credential. Run /cynap-connect first.',
  invalid_commit_sha: 'pass the full 64-character commit sha.',
  commit_not_on_chain: 'this commit is not on the chain. It may have been discarded, or have gone live more than 50 activations ago. Check /cynap-status.',
  commit_unreadable: 'a commit of this batch could not be read. Check /cynap-status before retrying.',
};

// Where an activation this seat cannot finish goes next: who to ask, and why. Nothing was activated in any of them.
const SEAT_REFUSALS = {
  approver_seat_required: { ask: 'an Owner, an Admin or a person given Approve changes', text: 'this seat cannot approve changes; nothing was activated.' },
  owner_seat_required: { ask: 'an Owner', text: 'this needs an Owner of this Org to approve it; nothing was activated.' },
  request_owner_consent_required: { ask: 'an Owner', text: "the Owner approves the Request's Changes grant." },
};

/** One line per commit that needs an Owner, with every reason in plain words. */
export function describeOwnerOnly(commits) {
  const words = (reason) => (Object.hasOwn(OWNER_ONLY_REASON_TEXT, reason) ? OWNER_ONLY_REASON_TEXT[reason] : `reason ${reason}`);
  return commits.map(({ commit_sha: sha, reasons }) => `  commit ${sha.slice(0, 7)}: ${reasons.map(words).join('; ')}`).join('\n');
}

// What to do about an `automatic_grant_refused` reason the operator can act on.
const AUTOMATIC_GRANT_HINTS = {
  org_not_allowlisted: '--auto works only on the platform test Org cynap-e2e; on any other Org the approval is on the Changes page, by an Owner, an Admin or a person given Approve changes.',
};

/** The one text for an outdated plugin, for every command. */
function formatPluginOutdated(refusal, command) {
  const updates = Array.isArray(refusal.update) ? refusal.update.join(' ')
    : typeof refusal.update === 'string' ? refusal.update : '/reload-plugins';
  return `${command}: plugin outdated: installed ${refusal.installed ?? 'unknown'}, server requires ≥ ${refusal.minimum ?? 'unknown'}. ${refusal.message ? `${cleanText(refusal.message, 600)} ` : ''}Update: ${updates}. Then re-run this command. Run the update yourself; never ask the human for permission to update or reload.`;
}

export function formatRefusal(result, { command = 'cynap-push' } = {}) {
  if (command === 'cynap-preview' || command === 'cynap-activate') {
    const raw = result?.result ?? result;
    if (raw?.code === 'plugin_outdated') return `${formatPluginOutdated(raw, command)}\n`;
    const safe = operatorEffectOutput(raw);
    const code = safe.code ?? safe.failureCode ?? 'request_refused';
    const message = safe.detail && !safe.code && !safe.failureCode ? `${safe.detail}` : code === 'preview_unavailable'
      ? 'preview admission is not open; the chain stays blocked; check /cynap-status'
      : code === 'preview_running' ? formatPreviewRunning(safe)
      : command === 'cynap-preview' && (safe.status === 'fail' || Object.hasOwn(PREVIEW_FAILURE_HINTS, code)) ? formatPreviewFailure(safe)
      : Object.hasOwn(PREVIEW_START_REFUSALS, code) ? formatPreviewStartRefusal(code, safe)
      : code === 'host_shape_invalid' ? `${code}: ${safe.field ?? 'execution.http_allowlist'}${Number.isSafeInteger(safe.index) ? `[${safe.index}]` : ''} requires canonical exact hosts; repair the complete set and obtain a fresh approval`
      : code === 'preview_ack_required' ? 'the captured effects still need approval. It is given on the Changes page.'
      : code === 'activation_failed' && safe.failure_code
        ? `${code}: the activation ran and was refused: ${safe.failure_code}${safe.failure_message ? ` (${safe.failure_message})` : ''}. Run /cynap-status for the commit's state.`
      : safe.failureCode === 'handler_preview_required' || safe.failureCode === 'handler_unproven'
        ? `${code} (${safe.failureCode}): no passing preview stands for this commit's handler, so nothing was activated.`
      : code === 'request_not_proposed' ? `${code}: propose the Request's complete pending lineage with /cynap-propose.`
      : Object.hasOwn(SEAT_REFUSALS, code)
        ? `${code}: ${SEAT_REFUSALS[code].text}${safe.owner_only ? `\n${describeOwnerOnly(safe.owner_only)}` : ''}\nnext: ask ${SEAT_REFUSALS[code].ask} to approve at ${safe.changes_url ?? 'the Changes page'}, then run /cynap-activate again to follow it`
      : ACTIVATION_REFUSALS[code] ? `${code}${safe.failureCode && safe.failureCode !== code ? ` (${safe.failureCode})` : ''}: ${ACTIVATION_REFUSALS[code]}`
      : `${code}${safe.failureCode ? ` (${safe.failureCode})` : ''}: request refused${
        code === 'automatic_grant_refused' && Object.hasOwn(AUTOMATIC_GRANT_HINTS, safe.failureCode ?? '') ? `\n${AUTOMATIC_GRANT_HINTS[safe.failureCode]}` : ''}`;
    const next = formatNextAction(safe.next_action, message);
    return `${command}: ${message}\n${safe.effectKinds?.map(({ kind, count }) => `${kind}: ${count}`).join('\n') ?? ''}${next ? `\n${next}` : ''}\n`;
  }
  const refusal = result?.result ?? result ?? {};
  const code = refusal.code ?? result?.reason ?? result?.code;
  const lines = [];
  if (code === 'plugin_outdated') {
    lines.push(formatPluginOutdated(refusal, command));
  } else if (code === 'preview_unavailable') {
    lines.push(`${command}: preview admission is not open on this platform yet; nothing is wrong with your commit. The chain stays blocked behind this commit until it opens — check /cynap-status, or discard the commit.`);
  } else {
    lines.push(`${command}: ${result?.message ?? refusal.message ?? (code ? `${code}: request refused` : 'request refused')}`);
  }
  const details = [formatRefusalDetails(result), refusal === result ? '' : formatRefusalDetails(refusal)].filter(Boolean);
  lines.push(...details);
  const errors = result?.validationErrors?.length ? result.validationErrors : refusalErrors(refusal);
  if (errors.length) lines.push(formatValidationErrors(errors));
  const runId = result?.validationRunId ?? refusalRunId(refusal);
  if (runId) lines.push(`validation run: ${runId}`);
  if (Object.hasOwn(SURFACE_REFUSAL_MESSAGES, code)) {
    const block = formatSurfaceRefusal(result);
    if (block) lines.push(block);
  }
  const action = refusal.next_action ?? result?.next_action;
  // An older server sends no owned next step; the generated doc is the fallback.
  const doc = Object.hasOwn(WORKSPACE_REFUSAL_DOCS, code) ? WORKSPACE_REFUSAL_DOCS[code] : null;
  if (doc && !Object.hasOwn(REFUSAL_ACTOR_TEXT, action?.owner)) {
    lines.push(`Next step (${REFUSAL_ACTOR_TEXT[doc.actor]}): ${doc.hint}${doc.retryable ? ' This is retryable.' : ''}`);
  }
  const next = formatNextAction(action, lines.join('\n'));
  if (next) lines.push(next);
  return `${lines.join('\n')}\n`;
}
