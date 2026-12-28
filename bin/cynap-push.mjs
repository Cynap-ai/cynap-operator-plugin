#!/usr/bin/env node
// /cynap-push — spec §7.3. Plans create/update/delete against `.cynap/state.json`, refuses
// locally on a non-activatable path, runs the org's checks/ suite (if any) against the planned
// bytes, validates against the tip, and commits. Never activates (spec: "/cynap-push never
// activates"). Zero external dependencies — Node built-ins + sibling lib modules only.

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { stablePortForSlug } from '../lib/connect.mjs';
import { candidateUrl } from '../lib/candidate-url.generated.mjs';
import { encodeContent } from '../lib/content-codec.mjs';
import { checkCommitEffectSpan, classifyPath, collectFingerprintPaths, effectForKind, evaluateChecks } from './cynap-checks-core.mjs';
import { buildPushPlan } from '../lib/workspace-diff.mjs';
import { automationsMissingCustomerAiConfig, formatCustomerAiConfigWarning } from '../lib/customer-ai-config-warning.mjs';
import { classifyForPush } from '../lib/workspace-kinds.mjs';
import { listTools } from './cynap-tools.mjs';
import { runChecksPreflight } from '../lib/workspace-checks-preflight.mjs';
import { formatRefusal, refusalErrors, refusalRunId, SURFACE_REFUSAL_MESSAGES, PLUGIN_OUTDATED_EXIT_CODE } from '../lib/format-refusal.mjs';
import {
  assertConnectedOrg,
  listLocalFiles,
  mcpCall,
  RESERVED_DIR,
  readState,
  resolveOrgSlug,
  resolveWorkspaceDir,
  sha256Hex,
  writeStateAtomic,
} from '../lib/workspace-sync.mjs';
import { applyGlobalFlags } from '../lib/cli-globals.mjs';
import { BASELINE_COMPATIBLE_FLAGS, formatBaselineResult, pushBaseline } from '../lib/baseline-push.mjs';

// The server's intent vocabulary (`WORKSPACE_COMMIT_INTENTS`, commit-types.ts), pinned by a parity test.
// `baseline` is reachable only as `--baseline`: it carries no changes, so it never rides `--intent`.
export const VALID_INTENTS = new Set(['edit', 'repair', 'revert', 'provision', 'migration', 'drift_repair', 'baseline']);
const SURFACE_ID_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;
// The overview the `summarize-your-change` skill wrote for this push.
const CHANGE_OVERVIEW_FILE = 'change-overview.json';
const TOUCHED_LINKS_DROPPED_NOTICE = `warning: this Cynap backend does not accept touched_links yet, so the commit landed without them. ${RESERVED_DIR}/${CHANGE_OVERVIEW_FILE} was kept; rewrite or delete it before the next push.`;
const PUSH_FLAGS = new Set([
  ...BASELINE_COMPATIBLE_FLAGS, '--dry-run', '-m', '--message', '--intent', '--rebuild', '--request',
]);
const REQUEST_NUMBER_ERROR = 'cynap-push: --request needs a Request number (1–15 digits, starting with 1–9)';

function readPushValue(flag, value, message = `cynap-push: ${flag} needs a value`) {
  if (value === undefined || PUSH_FLAGS.has(value)) throw new Error(message);
  return value;
}

export function parsePushArgs(argv) {
  if (argv.includes('--baseline')) return parseBaselineArgs(argv);
  const args = { dir: null, dryRun: false, json: false, message: null, intent: 'edit', proxyUrl: null, rebuild: null, requestNumber: null, baseline: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--dir') args.dir = readPushValue(flag, argv[++i]);
    else if (flag === '--dry-run') args.dryRun = true;
    else if (flag === '--json') args.json = true;
    else if (flag === '-m' || flag === '--message') args.message = readPushValue(flag, argv[++i]);
    else if (flag === '--intent') args.intent = readPushValue(flag, argv[++i]);
    else if (flag === '--proxy-url') args.proxyUrl = readPushValue(flag, argv[++i]);
    else if (flag === '--rebuild') args.rebuild = readPushValue(flag, argv[++i]);
    else if (flag === '--request') {
      if (args.requestNumber !== null) throw new Error('cynap-push: pass --request only once');
      const number = readPushValue(flag, argv[++i], REQUEST_NUMBER_ERROR);
      if (!/^[1-9][0-9]{0,14}$/.test(number) || number !== number.trim()) {
        throw new Error(REQUEST_NUMBER_ERROR);
      }
      args.requestNumber = Number(number);
    } else throw new Error(`cynap-push: unrecognized argument "${flag}"`);
  }
  if (!args.dryRun && !args.message) throw new Error('cynap-push: -m/--message is required (unless --dry-run)');
  if (args.intent === 'baseline') throw new Error('cynap-push: a baseline is requested with --baseline alone, never --intent baseline');
  if (!VALID_INTENTS.has(args.intent)) {
    throw new Error(`cynap-push: --intent must be one of ${[...VALID_INTENTS].filter((intent) => intent !== 'baseline').join(', ')}`);
  }
  if (args.requestNumber !== null && args.rebuild !== null) {
    throw new Error('cynap-push: --request cannot be combined with --rebuild');
  }
  if (args.rebuild !== null && !SURFACE_ID_PATTERN.test(args.rebuild ?? '')) {
    throw new Error('cynap-push: --rebuild needs a surface id (the <id> of surfaces/<id>/)');
  }
  return args;
}

/** `--baseline` refuses to combine with any flag that would shape a push. */
function parseBaselineArgs(argv) {
  const args = { dir: null, dryRun: false, json: false, message: null, intent: 'baseline', proxyUrl: null, rebuild: null, baseline: true };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!BASELINE_COMPATIBLE_FLAGS.has(flag)) {
      throw new Error(`cynap-push: --baseline takes no other flag ("${flag}"); it sends only the baseline request for the last pulled tip`);
    }
    if (flag === '--dir') args.dir = readPushValue(flag, argv[++i]);
    else if (flag === '--json') args.json = true;
    else if (flag === '--proxy-url') args.proxyUrl = readPushValue(flag, argv[++i]);
  }
  return args;
}

function changeOverviewPath(dir) {
  return join(dir, RESERVED_DIR, CHANGE_OVERVIEW_FILE);
}

/**
 * The skill-produced `change_overview`. The server owns every rule about its shape
 * (`StructuredOverviewSchema`), so this reads and parses the JSON and checks nothing else.
 * Returns `{ overview }` (null when the skill wrote none) or `{ error }` for unparseable JSON.
 */
function readChangeOverview(dir) {
  const path = changeOverviewPath(dir);
  if (!existsSync(path)) return { overview: null };
  try {
    return { overview: JSON.parse(readFileSync(path, 'utf8')) };
  } catch (error) {
    return { error: `${RESERVED_DIR}/${CHANGE_OVERVIEW_FILE} is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * A backend older than `touched_links` strips it and answers success, so the links
 * would be lost without a word. Send them only when the connected `workspace_commit` lists the field.
 */
async function overviewForBackend(overview, { proxyUrl, fetchImpl }) {
  if (overview === null || typeof overview !== 'object' || !Object.hasOwn(overview, 'touched_links')) {
    return { overview, linksDropped: false };
  }
  const tools = await listTools({ proxyUrl, fetchImpl });
  const commit = tools.find((tool) => tool.name === 'workspace_commit');
  if (commit?.inputSchema?.properties?.change_overview?.properties?.touched_links) return { overview, linksDropped: false };
  const { touched_links: _dropped, ...rest } = overview;
  return { overview: rest, linksDropped: true };
}

async function resolvePushRequest(call, number, org) {
  const failed = (detail) => ({
    ok: false, reason: 'request_lookup_failed', message: `request_lookup_failed: Request ${number} in ${org}: ${detail}`,
  });
  try {
    const status = await call('workspace_status', {});
    if (status?.ok !== true || status.org_slug !== org) return failed('proxy Org could not be confirmed');
    const read = await call('request_get', { number });
    if (read?.ok === false) return failed(read.code ?? 'request_get refused');
    if (read?.request === null) return {
      ok: false, reason: 'request_not_found', message: `request_not_found: no Request ${number} in ${org}.`,
    };
    if (read?.request?.number !== number || typeof read.request.id !== 'string' || !read.request.id.trim()) {
      return failed('request_get returned an invalid Request identity');
    }
    return { ok: true, request: { number, id: read.request.id } };
  } catch (error) {
    if (error?.reason === 'plugin_outdated') throw error;
    return failed(error instanceof Error ? error.message : String(error));
  }
}

function readLocalFileMap(dir) {
  const map = new Map();
  for (const path of listLocalFiles(dir)) map.set(path, sha256Hex(readFileSync(join(dir, path))));
  return map;
}

/**
 * The surfaces a successful commit built: every surface the push touched (or
 * `--rebuild` named) that still has a file after it. A surface the push deleted outright built
 * nothing, so it gets no candidate line.
 */
export function builtSurfaceIds(plan, nextFiles, rebuild) {
  const ids = new Set(rebuild ? [rebuild] : []);
  for (const path of [...plan.creates, ...plan.updates, ...plan.deletes]) {
    const match = /^surfaces\/([^/]+)\//.exec(path);
    if (match) ids.add(match[1]);
  }
  const paths = Object.keys(nextFiles);
  return [...ids].filter((id) => paths.some((path) => path.startsWith(`surfaces/${id}/`))).sort();
}

/** The portal origin the connected proxy logs in against (its `/health` `mintHost`), or null. */
async function readMintHost(proxyUrl, fetchImpl) {
  try {
    const res = await fetchImpl(new URL('/health', proxyUrl).href, { method: 'GET', signal: AbortSignal.timeout(1_500) });
    const health = res?.ok ? await res.json() : null;
    return typeof health?.mintHost === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(health.mintHost) ? health.mintHost : null;
  } catch {
    return null; // No origin: the candidate line prints the portal path alone.
  }
}

export async function push({ cwd = process.cwd(), argv = [], fetchImpl = fetch, onPhase = () => {}, sleepImpl } = {}) {
  const args = parsePushArgs(argv);
  onPhase('reading local workspace…');
  const org = resolveOrgSlug({ cwd });
  const proxyUrl = args.proxyUrl ?? `http://127.0.0.1:${stablePortForSlug(org)}/mcp`;
  const dir = resolveWorkspaceDir({ cwd, dir: args.dir, org });

  if (args.baseline) {
    const call = (name, callArgs) => mcpCall(proxyUrl, name, callArgs, { fetchImpl });
    const result = await pushBaseline({ dir, org, call, sleepImpl, onPhase });
    if (!result.ok || result.pending) return result;
    return { ...result, mintHost: result.portalPath ? await readMintHost(proxyUrl, fetchImpl) : null };
  }

  const state = readState(dir);
  if (!state) return { ok: false, reason: 'no_state', message: `${dir}: no .cynap/state.json — run /cynap-pull first.` };
  assertConnectedOrg(state, org, dir);

  const base = new Map(Object.entries(state.files));
  const local = readLocalFileMap(dir); // throws WorkspaceSyncError on a symlink (spec §7.1)
  const plan = buildPushPlan({ base, local });

  // `--rebuild <surfaceId>` is a no-change operator commit — the platform never
  // commits into an org chain, so a new SDK minor reaches a surface only through this push.
  if (!args.rebuild && plan.creates.length === 0 && plan.updates.length === 0 && plan.deletes.length === 0) {
    if (args.requestNumber !== null) {
      return { ok: false, reason: 'no_changes', message: 'no_changes: the local tree matches the last pull.' };
    }
    return { ok: true, noop: true, message: 'nothing to push — the local tree matches the last pull.' };
  }

  // Step 1: refuse locally on a non-activatable path, naming each path's entrance (spec §4.3/§7.3).
  const touched = [...plan.creates, ...plan.updates, ...plan.deletes];
  const refusals = touched.map((path) => classifyForPush(path, classifyPath)).filter(Boolean);
  if (refusals.length > 0) {
    return {
      ok: false,
      reason: 'kind_not_activatable',
      refusals,
      message: refusals.map((r) => `${r.path}: ${r.kind}${r.entrance ? ` (entrance: ${r.entrance})` : ''}`).join('\n'),
    };
  }

  // The SDK's one commit-effect rule, the backend's own: the local tree is the post-change tree.
  const deleted = new Set(plan.deletes);
  const span = checkCommitEffectSpan(touched.map((path) => ({ path, deleted: deleted.has(path) })), (path) => local.has(path));
  if (span) {
    return { ok: false, reason: 'commit_spans_irreversible_effects', effects: span.effects,
      paths: touched.map((path) => ({ path, class: effectForKind(classifyPath(path)) })),
      message: span.message };
  }

  const { overview: changeOverview, error: overviewError } = readChangeOverview(dir);
  if (overviewError) return { ok: false, reason: 'change_overview_unreadable', message: overviewError };

  if (args.requestNumber !== null && changeOverview === null) {
    return { ok: false, reason: 'change_overview_required',
      message: 'change_overview_required: write .cynap/change-overview.json before a Request-bound push.' };
  }

  const plannedBytes = new Map();
  for (const path of [...plan.creates, ...plan.updates]) plannedBytes.set(path, readFileSync(join(dir, path)));
  for (const path of plan.deletes) plannedBytes.set(path, null);

  const call = (name, callArgs) => mcpCall(proxyUrl, name, callArgs, { fetchImpl });

  const requestLookup = args.requestNumber === null ? null
    : await resolvePushRequest(call, args.requestNumber, org);
  if (requestLookup?.ok === false) return requestLookup;
  const request = requestLookup?.request;

  // Step 2: checks preflight — no skip flag, because a commit that can't activate blocks the chain.
  onPhase('running live checks…');
  const preflight = await runChecksPreflight({
    call,
    resolvePlanned: (path) => (plannedBytes.has(path) ? plannedBytes.get(path) : undefined),
    plannedPaths: [...plannedBytes.keys()],
    evaluateChecks,
    collectFingerprintPaths,
    // The pull already holds most of what the preflight reads: reuse a local file whose sha256
    // is the one asked for, and read over the wire only what differs.
    resolveLocal: (path, sha256) => {
      if (local.get(path) !== sha256) return undefined;
      const bytes = readFileSync(join(dir, path));
      return sha256Hex(bytes) === sha256 ? new Uint8Array(bytes) : undefined;
    },
    base: { sha: state.base, files: base },
  });
  if (preflight.ran && preflight.run.status === 'fail') {
    const f = preflight.firstFailure;
    return {
      ok: false,
      reason: 'checks_failed',
      run: preflight.run,
      message: `checks failed: ${f ? `${f.op} ${f.file}: ${f.detail}` : 'unknown assertion failed'}${f?.guidance ? ` — ${f.guidance}` : ''}`,
    };
  }

  const operations = [
    ...plan.creates.map((path) => ({ op: 'create', path, ...encodeContent(plannedBytes.get(path)) })),
    ...plan.updates.map((path) => ({ op: 'update', path, ...encodeContent(plannedBytes.get(path)) })),
    ...plan.deletes.map((path) => ({ op: 'delete', path })),
  ];
  const changes = { operations };

  // Step 3: validate against the tip; refuse on findings.
  onPhase('validating…');
  const validated = await call('workspace_validate', { changes });
  if (validated?.ok === false) {
    return {
      ok: false,
      reason: validated.code ?? 'validation_failed',
      result: validated,
      validationErrors: refusalErrors(validated),
      validationRunId: refusalRunId(validated),
      message: `workspace_validate refused: ${validated.code}${validated.message ? ` — ${validated.message}` : ''}`,
    };
  }
  // A validation RUN that failed carries no `ok` field — only `status` and its findings. It is
  // the verdict workspace_commit reaches for these bytes, so a dry run must not report it as a pass.
  if (validated?.status === 'failed') {
    const errors = Array.isArray(validated.errors) ? validated.errors : [];
    return {
      ok: false,
      reason: 'validation_failed',
      result: validated,
      validationErrors: errors,
      validationRunId: refusalRunId(validated),
      message: `workspace_validate found ${errors.length} error${errors.length === 1 ? '' : 's'} — workspace_commit refuses these bytes.`,
    };
  }

  if (args.dryRun) {
    const liveTree = await call('workspace_tree', { commit: 'live', prefix: 'checks/', include_hashes: true });
    if (liveTree?.ok === false) return { ok: false, reason: liveTree.code, result: liveTree, message: liveTree.message };
    return { ok: true, dryRun: true, plan, checksRan: preflight.ran, checks: preflight.run,
      checkBase: liveTree.commit_sha ?? null, validated, ...(request ? { request } : {}) };
  }

  // Step 4: commit.
  onPhase('committing…');
  const { overview: sentOverview, linksDropped } = await overviewForBackend(changeOverview, { proxyUrl, fetchImpl });
  const committed = await call('workspace_commit', {
    ...(validated.price_catalog_revision ? { expected_price_catalog_revision: validated.price_catalog_revision } : {}),
    changes,
    message: args.message,
    intent: args.intent,
    expected_head_sha: state.base,
    ...(request ? { request_id: request.id } : {}),
    ...(sentOverview === null ? {} : { change_overview: sentOverview }),
    ...(args.rebuild ? { rebuild_surface_id: args.rebuild } : {}),
  });

  if (committed?.ok === false) {
    if (committed.code === 'parent_mismatch') {
      return {
        ok: false,
        reason: 'parent_mismatch',
        tip: committed.tip,
        message: `the accepted tip moved — run /cynap-pull. Current tip: ${committed.tip?.sha} by ${committed.tip?.author_id}: "${committed.tip?.message}"`,
      };
    }
    if (committed.code === 'chain_full') {
      return {
        ok: false,
        reason: 'chain_full',
        depth: committed.depth,
        nextCommitSha: committed.next_commit_sha,
        message: `the accepted chain is full (${committed.depth} pending) — activate or discard a pending commit before pushing again.`,
      };
    }
    if (Object.hasOwn(SURFACE_REFUSAL_MESSAGES, committed.code)) {
      return {
        ok: false,
        reason: committed.code,
        result: committed,
        findings: Array.isArray(committed.findings) ? committed.findings : [],
        hint: typeof committed.hint === 'string' ? committed.hint : null,
        retryable: committed.retryable === true,
        message: `${committed.code}: ${SURFACE_REFUSAL_MESSAGES[committed.code]}.`,
      };
    }
    return {
      ok: false,
      reason: committed.code,
      result: committed,
      validationErrors: refusalErrors(committed),
      validationRunId: refusalRunId(committed),
      message: `workspace_commit refused: ${committed.code}${committed.message ? ` — ${committed.message}` : ''}`,
    };
  }

  const commitSha = committed.commit.commit_sha;

  // Step 5: update state atomically.
  const nextFiles = { ...state.files };
  for (const path of plan.creates) nextFiles[path] = local.get(path);
  for (const path of plan.updates) nextFiles[path] = local.get(path);
  for (const path of plan.deletes) delete nextFiles[path];
  writeStateAtomic(dir, { org, base: commitSha, files: nextFiles });
  // One overview per commit, never carried to the next push, unless part of it was not sent.
  if (!linksDropped) rmSync(changeOverviewPath(dir), { force: true });

  // Step 6: print the chain position + Spec A's activation block (verbatim, when present).
  const readBack = await call('workspace_get_commit', { sha: commitSha });
  const surfaces = builtSurfaceIds(plan, nextFiles, args.rebuild);
  const mintHost = surfaces.length > 0 ? await readMintHost(proxyUrl, fetchImpl) : null;

  return {
    ok: true,
    commitSha,
    replayed: committed.replayed === true,
    touchedLinksDropped: linksDropped,
    plan,
    state: readBack?.ok === false ? null : readBack?.state ?? null,
    position: readBack?.ok === false ? null : readBack?.position ?? null,
    activation: committed.activation ?? null,
    nextAction: committed.activation?.next_action ?? committed.next_action ?? readBack?.next_action ?? null,
    candidateUrls: surfaces.map((id) => {
      // The commit read names the route a page with no landing view opens on.
      const entry = readBack?.surface_entry_paths?.[id];
      return candidateUrl(mintHost, org, commitSha, id, typeof entry === 'string' ? entry : '');
    }),
    surfaceWarnings: Array.isArray(committed.surface_warnings) ? committed.surface_warnings : [],
    customerAiConfigMissing: automationsMissingCustomerAiConfig(dir, [...local.keys()]),
  };
}

/**
 * One commit warning. A `build_fact` warning is advice matched to this push (a Build Fact),
 * never a refusal; it names the fact id so the agent can vote on it with build_facts_query.
 */
function formatSurfaceWarning(warning) {
  const at = warning.file ? `${warning.file}${warning.line ? `:${warning.line}` : ''}: ` : '';
  if (warning.source === 'build_fact') {
    return `build fact [${warning.fact_id}] ${at}${warning.message}${warning.suggested_fix ? `\n  fix: ${warning.suggested_fix}` : ''}`;
  }
  return `warning: [${warning.rule}] ${at}${warning.message}`;
}

/** The Build Fact advice on a validation run, in the commit's warning shape. */
function buildFactWarnings(validated) {
  const warnings = Array.isArray(validated?.warnings) ? validated.warnings : [];
  return warnings
    .filter((finding) => finding?.code === 'build_fact_advisory' && typeof finding.fact_id === 'string')
    .map((finding) => ({
      source: 'build_fact', rule: 'build_fact_advisory', fact_id: finding.fact_id,
      ...(finding.path ? { file: finding.path } : {}), message: finding.message,
      ...(finding.suggested_fix ? { suggested_fix: finding.suggested_fix } : {}),
    }));
}

function printRefusal(result) {
  process.stderr.write(formatRefusal(result));
}

export async function main(argv = process.argv.slice(2), { cwd, fetchImpl } = {}) {
  let result;
  const started = Date.now();
  const onPhase = (phase) => process.stderr.write(`[${Math.floor((Date.now() - started) / 1000)}s] ${phase}\n`);
  try {
    result = await push({ argv, onPhase, cwd, fetchImpl });
  } catch (error) {
    // A local-safety violation (a symlink in the tree, a malformed state.json) THROWS rather
    // than returning a structured {ok:false} — same stderr+exit1 shape either way.
    process.stderr.write(`cynap-push: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = error?.reason === 'plugin_outdated' ? PLUGIN_OUTDATED_EXIT_CODE : 1;
    return { ok: false, reason: 'error', message: error instanceof Error ? error.message : String(error) };
  }
  if (!result.ok) {
    printRefusal(result);
    process.exitCode = (result.reason === 'plugin_outdated' || result.result?.code === 'plugin_outdated') ? PLUGIN_OUTDATED_EXIT_CODE : 1;
    return result;
  }
  if (result.noop) {
    process.stdout.write(`${result.message}\n`);
    return result;
  }
  if (result.baseline) {
    process.stdout.write(argv.includes('--json') ? `${JSON.stringify(result, null, 2)}\n` : formatBaselineResult(result, result.mintHost ?? null));
    return result;
  }
  if (result.dryRun) {
    if (argv.includes('--json')) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else {
      if (result.request) process.stdout.write(`Request ${result.request.number} (${result.request.id})\n`);
      for (const op of ['creates', 'updates', 'deletes']) {
        process.stdout.write(`${op}: ${result.plan[op].length}\n`);
        for (const path of result.plan[op]) {
          const kind = classifyPath(path);
          const effect = effectForKind(kind);
          process.stdout.write(`  ${path} (${kind}${effect ? `, ${effect}` : ''})\n`);
        }
      }
      const checks = result.checks?.suites?.flatMap((suite) => suite.assertions.map((assertion) => ({ suite, assertion }))) ?? [];
      process.stdout.write(`checks (live suite + this push's check files @${result.checkBase ?? 'empty'}): ${checks.filter(({ assertion }) => assertion.passed).length} passed\n`);
      for (const { suite, assertion } of checks) process.stdout.write(`  ${suite.id ?? suite.file ?? 'suite'}: ${assertion.op ?? assertion.name ?? 'check'}\n`);
      process.stdout.write(`validation: ${result.validated?.status ?? 'passed'}${result.validated?.id ? ` (run ${result.validated.id})` : ''}\n`);
      for (const warning of buildFactWarnings(result.validated)) process.stdout.write(`${formatSurfaceWarning(warning)}\n`);
    }
    return result;
  }
  if (argv.includes('--json')) process.stdout.write(
    `${JSON.stringify(
      {
        commit_sha: result.commitSha,
        replayed: result.replayed,
        chain_state: result.state,
        chain_position: result.position,
        activation: result.activation,
        ...(result.touchedLinksDropped ? { touched_links_dropped: true } : {}),
        ...(result.candidateUrls.length > 0 ? { candidate_urls: result.candidateUrls } : {}),
        ...(result.surfaceWarnings.length > 0 ? { surface_warnings: result.surfaceWarnings } : {}),
        ...(result.customerAiConfigMissing.length > 0 ? { customer_ai_config_missing: result.customerAiConfigMissing } : {}),
      },
      null,
      2
    )}\n`
  );
  else {
    process.stdout.write(`committed ${result.commitSha}${result.state ? ` (${result.state})` : ''}\n`);
    if (result.touchedLinksDropped) process.stdout.write(`${TOUCHED_LINKS_DROPPED_NOTICE}\n`);
    for (const url of result.candidateUrls) process.stdout.write(`candidate: ${url}\n`);
    for (const warning of result.surfaceWarnings) process.stdout.write(`${formatSurfaceWarning(warning)}\n`);
    if (result.customerAiConfigMissing.length > 0) process.stdout.write(`${formatCustomerAiConfigWarning(result.customerAiConfigMissing)}\n`);
    if (result.nextAction?.command) process.stdout.write(`next: ${result.nextAction.command}${result.nextAction.reason ? ` — ${result.nextAction.reason}` : ''}\n`);
    if (result.nextAction?.kind === 'baseline_required') process.stdout.write('Live files this commit changes or deletes differ from the recorded live version, or have none, so activation would refuse it. Stop and hand off to platform on-call with the listed paths (not /cynap-push --baseline, which is the first checkpoint only).\n');
    if (result.nextAction?.kind === 'handler_preview_required') process.stdout.write(`Preview the handler before activation: /cynap-preview <automation-id> ${result.commitSha}\n`);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  applyGlobalFlags(import.meta.url);
  main();
}
