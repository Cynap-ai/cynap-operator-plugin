#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describeReady, readinessOf } from '../lib/activation-readiness.mjs';
import { channelLines } from '../lib/channel-lines.mjs';
import { probeProxyHealth, stablePortForSlug } from '../lib/connect.mjs';
import { cleanText } from '../lib/effect-disclosure.mjs';
import { formatNextAction, formatRefusal, FROZEN_CHAIN_NEXT_STEP, PLUGIN_OUTDATED_EXIT_CODE } from '../lib/format-refusal.mjs';
import { assertConnectedOrg, mcpCall, readState, resolveOrgSlug, resolveWorkspaceDir, STATE_REL_PATH } from '../lib/workspace-sync.mjs';
import { applyGlobalFlags } from '../lib/cli-globals.mjs';

export function parseStatusArgs(argv) {
  if (argv.length === 0) return { dir: null, json: false, baseline: null, commit: null };
  const args = { dir: null, json: false, baseline: null, commit: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir' && argv[i + 1]) args.dir = argv[++i];
    else if (argv[i] === '--json') args.json = true;
    // Read one baseline outcome by the id `/cynap-push --baseline` printed.
    else if (argv[i] === '--baseline' && argv[i + 1]) args.baseline = argv[++i];
    else if (argv[i] === '--commit' && /^[a-f0-9]{64}$/.test(argv[i + 1] ?? '')) args.commit = argv[++i];
    else throw new Error('Usage: cynap-status.mjs [--dir <workspace>] [--json] [--baseline <request-id>] [--commit <exact-sha>]');
  }
  return args;
}

export async function status({ cwd = process.cwd(), argv = [], fetchImpl = fetch, probe = probeProxyHealth } = {}) {
  const args = parseStatusArgs(argv);
  const org = resolveOrgSlug({ cwd });
  const root = resolveWorkspaceDir({ cwd, dir: args.dir, org });
  const statePath = join(root, STATE_REL_PATH);
  const state = existsSync(statePath) ? readState(root) : null;
  if (state) assertConnectedOrg(state, org, root);
  const workspace = { org, root: state ? root : null, statePath: state ? statePath : null };
  const operatorHome = join(homedir(), 'CynapOperator');
  const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '.claude-plugin', 'plugin.json'), 'utf8'));
  const slugs = existsSync(operatorHome) ? readdirSync(operatorHome).filter((slug) => existsSync(join(operatorHome, slug, '.mcp.json'))) : [];
  if (!slugs.includes(org)) slugs.push(org);
  const proxies = await Promise.all(slugs.map(async (slug) => ({ slug, port: stablePortForSlug(slug),
    health: await probe({ port: stablePortForSlug(slug), fetchImpl }) })));
  const selected = proxies.find((item) => item.slug === org);
  if (!selected.health?.ok) return { ok: false, reason: 'proxy_down', org, workspace, proxies, installedVersion: manifest.version,
    message: `the ${org} proxy is not healthy — run /cynap-connect ${org}.` };
  const platform = await mcpCall(`http://127.0.0.1:${selected.port}/mcp`, 'workspace_status',
    args.baseline ? { baseline_request_id: args.baseline } : {}, { fetchImpl });
  if (platform?.ok === false) return { ok: false, reason: platform.code, result: platform, org, workspace, proxies, installedVersion: manifest.version, message: platform.message };
  return { ok: true, org, workspace, proxies, platform, commit: args.commit, installedVersion: manifest.version, localBase: state?.base ?? null,
    behind: Boolean(state && state.base !== platform.accepted_tip) };
}

/** The next action as printed. A seat that may approve runs the same command an Owner's does; the server names it only for an Owner.
 * A baseline is approved in its own review, never through that command. */
function nextActionFor(platform, activation) {
  const action = activation?.next_action;
  return action?.kind === 'owner_approval_required' && platform.can_approve === true && platform.baseline?.commit_sha !== activation.commit_sha
    ? { ...action, command: `/cynap-activate ${activation.commit_sha}` } : action;
}

export function formatStatus(result) {
  const lines = [];
  for (const proxy of result.proxies ?? []) {
    const health = proxy.health;
    lines.push(`${proxy.slug}: ${health?.ok ? 'UP' : 'DOWN'} on ${proxy.port}${health?.pluginVersion ? `, plugin ${health.pluginVersion}` : ''}${health?.pid ? `, pid ${health.pid}` : ''}${health?.startedAt ? `, since ${health.startedAt}` : ''}${health?.credExpiresInHours != null ? `, credential ${health.credExpiresInHours}h left` : ''}${health?.ok && health.pluginVersion !== result.installedVersion ? ' — STALE BUILD; reconnect to load the installed plugin' : ''}`);
  }
  if (!result.ok) return `${lines.join('\n')}\n${formatRefusal(result, { command: 'cynap-status' })}`;
  const s = result.platform;
  lines.push(`workspace: ${result.workspace.root ?? '(unresolved)'} (${result.org})`);
  // name the live commit and whether it is serving, not "deployed" (that only ever meant
  // a content manifest exists).
  const liveCommit = s.base_ref?.kind === 'commit' ? s.base_ref.value : null;
  lines.push(`live commit: ${liveCommit ?? (s.base_ref ? 'none (no commit activated yet)' : 'unknown')}`);
  lines.push(liveCommit ? describeReady(readinessOf(s, liveCommit)) : 'ready: unknown');
  if (s.accepted_tip && s.accepted_tip !== liveCommit) lines.push(`tip ${s.accepted_tip}: accepted, not activated`);
  const notOn = channelLines(s.channels);
  lines.push(...notOn);
  // The digest hashes classified config files only; a handler-code activation leaves it unchanged,
  // so it never stands in for what is serving. The live commit above is that.
  lines.push(`config digest: ${s.live_digest ?? 'none'} (config files only; handler code is not in it)`);
  if (s.deployment_state === 'degraded') lines.push('live deployment identity could not be read reliably; inspect the platform before activation');
  if (s.last_failure) {
    lines.push(`last failure: ${s.last_failure.code ?? s.last_failure.reason ?? JSON.stringify(s.last_failure)}`);
    if (typeof s.last_failure.message === 'string') lines.push(`  ${cleanText(s.last_failure.message, 1000)}`);
  }
  if (s.frozen) lines.push(`chain frozen: recovery currently needs a platform admin.\n  next: ${FROZEN_CHAIN_NEXT_STEP}`);
  const chain = Array.isArray(s.chain) ? s.chain : [];
  if (result.commit) {
    const target = result.commit;
    const entry = chain.find((item) => item.sha === target);
    const activation = Array.isArray(s.pending) ? s.pending.find((item) => item.commit_sha === target) : null;
    const ready = readinessOf(s, target);
    if (liveCommit === target && ready === 'yes') {
      lines.push(`activation ${target}: succeeded (live commit; native readiness yes)${notOn.length > 0 ? ', but see the website chat and mailbox lines above' : ''}`);
    } else if (entry || activation) {
      lines.push(`activation ${target}: ${activation?.state ?? 'pending; native activation detail unavailable'}`);
      if (activation?.failure_code) lines.push(`  failure: ${activation.failure_code}`);
      const next = formatNextAction(nextActionFor(s, activation));
      lines.push(next ? `  ${next.replaceAll('\n', '\n  ')}` : `  Check status with exact SHA: /cynap-status --commit ${target}`);
    } else {
      lines.push(`activation ${target}: unknown; missing from pending is not proof of success.`);
      lines.push(`  Check status with exact SHA: /cynap-status --commit ${target}`);
    }
  }
  lines.push(`pending chain: ${chain.length}`);
  for (const commit of chain) {
    const activation = s.pending?.find((entry) => entry.commit_sha === commit.sha);
    const action = nextActionFor(s, activation);
    lines.push(`  ${commit.sha} by ${commit.author_id ?? activation?.author ?? 'unknown'}: ${activation?.state ?? 'pending'}${action?.kind === 'blocked_by_chain' ? ` (blocked by ${action.next_commit_sha})` : ''}`);
    const next = formatNextAction(action);
    if (next) lines.push(`    ${next.replaceAll('\n', '\n    ')}`);
    else if (action?.kind) lines.push(`    next: ${action.kind}${action.reason ? ` — ${action.reason}` : ''}`);
  }
  const baseline = s.baseline;
  if (baseline && baseline.state !== 'none') {
    lines.push(`baseline: ${baseline.state}${baseline.commit_sha ? ` ${baseline.commit_sha}` : ''}${baseline.code ? ` (${baseline.code}${baseline.path ? ` ${baseline.path}` : ''})` : ''}`);
  }
  if (baseline?.next_action) lines.push(`  next: ${baseline.next_action}`);
  if (result.behind) lines.push(`local base ${result.localBase ?? 'none'} is behind the accepted tip — pull before editing.`);
  return `${lines.join('\n')}\n`;
}

export async function main(argv = process.argv.slice(2)) {
  const result = await status({ argv });
  process.stdout.write(argv.includes('--json') ? `${JSON.stringify(result, null, 2)}\n` : formatStatus(result));
  if (!result.ok) process.exitCode = result.reason === 'plugin_outdated' ? PLUGIN_OUTDATED_EXIT_CODE : 1;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  applyGlobalFlags(import.meta.url);
  main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
