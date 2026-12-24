#!/usr/bin/env node
// §8.1. The original PR-time projected-tree probe remains below. The
// post-publish mode is a six-leg public-mirror journey, with command seams so
// its decisions can be unit-tested without network access.

import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';

// The local projection machinery is build-only and, by design, never leaves
// the private monorepo. This module DOES ship -- it is the post-publish
// journey the published mirror runs against itself -- so it cannot hold a
// static import of a module the shipped tree does not contain: Node evaluates
// top-level imports eagerly, which is exactly what broke `--post-publish` on a
// fresh mirror clone. The only caller of this pair, runCleanMachineSmoke()
// below, runs ONLY the PR-time local-projection leg inside this private repo
// -- never `--post-publish` -- so the import is deferred until that call, and
// its absence in the shipped tree is inert.

const MARKETPLACE_NAME = 'cynap-operator-plugin';
const PLUGIN_ID = `cynap-operator@${MARKETPLACE_NAME}`;
const MIRROR_CACHE_SEGMENT = join('.claude', 'plugins', 'cache', MARKETPLACE_NAME);
const JOURNEY_SLUG = 'clean-machine-smoke';

class NotRun extends Error {}

function semverParts(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match ? match.slice(1).map(Number) : null;
}

function compareVersions(a, b) {
  const left = semverParts(a);
  const right = semverParts(b);
  if (!left || !right) throw new Error(`clean-machine-smoke: invalid stable semver comparison (${a}, ${b})`);
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export function selectPreviousReleaseTag(tags, currentVersion) {
  return tags
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag))
    .filter((tag) => compareVersions(tag.slice(1), currentVersion) < 0)
    .sort((a, b) => compareVersions(b.slice(1), a.slice(1)))[0] ?? null;
}

export function parsePluginList(text) {
  let value;
  try {
    value = JSON.parse(String(text));
  } catch {
    throw new Error('clean-machine-smoke: `claude plugin list --json` did not return valid JSON');
  }
  if (!Array.isArray(value)) throw new Error('clean-machine-smoke: `claude plugin list --json` must return an array');
  return value;
}

export function assertInstalledPlugin({ records, expectedVersion, homeDir }) {
  const record = records.find((candidate) => candidate?.id === PLUGIN_ID);
  if (!record) throw new Error(`clean-machine-smoke: ${PLUGIN_ID} is absent from plugin list JSON`);
  if (record.version !== expectedVersion) {
    throw new Error(`clean-machine-smoke: ${PLUGIN_ID} expected version ${expectedVersion}, got ${String(record.version)}`);
  }
  if (typeof record.installPath !== 'string' || record.installPath.length === 0) {
    throw new Error('clean-machine-smoke: installed plugin record has no installPath');
  }
  const expectedCache = resolve(homeDir, MIRROR_CACHE_SEGMENT);
  const installedPath = resolve(record.installPath);
  if (!isAbsolute(installedPath) || relative(expectedCache, installedPath).startsWith('..')) {
    throw new Error(`clean-machine-smoke: installPath ${record.installPath} is not under the ${MARKETPLACE_NAME} mirror cache`);
  }
  return record;
}

export function assertInstalledTreeDigests({ installedPath, mirrorDir }) {
  const manifest = JSON.parse(readFileSync(join(mirrorDir, 'projection-manifest.json'), 'utf8'));
  if (!manifest.files || typeof manifest.files !== 'object' || Object.keys(manifest.files).length === 0) {
    throw new Error('clean-machine-smoke: projected tag has no digest manifest files');
  }
  for (const [file, expectedDigest] of Object.entries(manifest.files)) {
    const installedFile = join(installedPath, file);
    if (!existsSync(installedFile)) throw new Error(`clean-machine-smoke: installed mirror is missing ${file}`);
    const actualDigest = createHash('sha256').update(readFileSync(installedFile)).digest('hex');
    if (actualDigest !== expectedDigest) throw new Error(`clean-machine-smoke: installed digest differs for ${file}`);
  }
}

function commandOutput(execFileSyncImpl, command, args, options) {
  const output = execFileSyncImpl(command, args, { encoding: 'utf8', ...options });
  return typeof output === 'string' ? output : Buffer.from(output ?? '').toString('utf8');
}

function failureText(error) {
  return [error?.stdout, error?.stderr, error?.message]
    .filter((part) => part !== undefined && part !== null)
    .map((part) => Buffer.isBuffer(part) ? part.toString('utf8') : String(part)).join('\n');
}

function expectCommandFailure(run, expected) {
  try {
    run();
  } catch (error) {
    const output = failureText(error);
    if (expected.test(output)) return output;
    throw new Error(`clean-machine-smoke: command failed without ${expected}: ${output}`);
  }
  throw new Error(`clean-machine-smoke: command unexpectedly succeeded; expected ${expected}`);
}

function taggedMirrorUrl(mirrorRepo, tag) {
  // CONFIRMED on a real GitHub runner: `#vX` pins marketplace add to this
  // exact immutable Git tag, including for the ANNOTATED tags this repo
  // actually creates (`git tag -a`). The `claude` CLI logs a benign warning
  // while resolving the tag object to its commit ("refs/tags/vX … is not a
  // commit") but installs correctly — legs 1-3 of the post-publish journey
  // passed against it. No code here needs to handle the peel; the CLI already
  // does.
  return `https://github.com/${mirrorRepo}.git#${tag}`;
}

function annotation(stdout, kind, title, message) {
  stdout.write(`::${kind} title=${title}::${message.replace(/\r?\n/g, ' ')}\n`);
}

const browserLaunchLog = (homeDir) => join(homeDir, 'browser-launches.log');

/**
 * PATH with stub `open`/`xdg-open` first. The stubs only record their arguments, so no plugin
 * release a leg installs can reach a real browser, whether or not it honours
 * CYNAP_OPERATOR_NO_BROWSER (releases before 0.16.0 ignore it).
 */
function browserGuardedPath(homeDir, path) {
  const stubDir = join(homeDir, 'browser-stubs');
  mkdirSync(stubDir, { recursive: true });
  for (const name of ['open', 'xdg-open']) {
    const stub = join(stubDir, name);
    writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${browserLaunchLog(homeDir)}'\n`);
    chmodSync(stub, 0o755);
  }
  return [stubDir, path].filter(Boolean).join(delimiter);
}

/** Runs one leg in a throwaway HOME, and fails it if anything tried to open a browser. */
export async function withFreshHome(run) {
  const homeDir = mkdtempSync(join(tmpdir(), 'cynap-operator-clean-home-'));
  // Legs also import installed plugin code into THIS process, so its own PATH is guarded too.
  const previousPath = process.env.PATH;
  process.env.PATH = browserGuardedPath(homeDir, previousPath);
  try {
    const result = await run(homeDir);
    if (existsSync(browserLaunchLog(homeDir))) {
      throw new Error(`clean-machine-smoke: the leg tried to open a browser: ${readFileSync(browserLaunchLog(homeDir), 'utf8').trim()}`);
    }
    return result;
  } finally {
    process.env.PATH = previousPath;
    rmSync(homeDir, { recursive: true, force: true });
  }
}

/**
 * The env every leg hands to the connects and proxies it spawns.
 *
 * `CYNAP_OPERATOR_NO_BROWSER=1` is set unconditionally: this is a JOURNEY,
 * not an operator sitting at a terminal, so it must never drive the operator's real
 * browser. The signal has to ride the environment because the login happens inside a
 * spawned proxy, out of reach of the injectable `open` seam. Suppression keeps the URL
 * report, so the journey still asserts on the authorize URL it constructed. The stubbed
 * PATH is what holds for a release that ignores the switch.
 */
function withHome(homeDir, baseEnv) {
  return {
    ...baseEnv, HOME: homeDir, CYNAP_OPERATOR_NO_BROWSER: '1', PATH: browserGuardedPath(homeDir, baseEnv.PATH),
    // No leg signs in; a set value only stops the staging proxy reading the operator's Keychain.
    CYNAP_STAGING_PROTECTION_BYPASS: 'unused',
  };
}

function listInstalled({ claudeBin, execFileSyncImpl, env }) {
  return parsePluginList(commandOutput(execFileSyncImpl, claudeBin, ['plugin', 'list', '--json'], { env }));
}

function installPinnedTag({ tag, expectedVersion, mirrorRepo, claudeBin, execFileSyncImpl, env, homeDir }) {
  commandOutput(execFileSyncImpl, claudeBin, ['plugin', 'marketplace', 'add', taggedMirrorUrl(mirrorRepo, tag)], { env });
  commandOutput(execFileSyncImpl, claudeBin, ['plugin', 'install', PLUGIN_ID, '--yes'], { env });
  return assertInstalledPlugin({ records: listInstalled({ claudeBin, execFileSyncImpl, env }), expectedVersion, homeDir });
}

function removeMarketplace({ claudeBin, execFileSyncImpl, env }) {
  commandOutput(execFileSyncImpl, claudeBin, ['plugin', 'marketplace', 'remove', MARKETPLACE_NAME], { env });
}

async function reservePort(requestedPort = 0) {
  const server = createServer();
  await new Promise((resolvePromise, reject) => { server.once('error', reject); server.listen(requestedPort, '127.0.0.1', resolvePromise); });
  const address = server.address();
  await new Promise((resolvePromise) => server.close(resolvePromise));
  if (!address || typeof address === 'string') throw new Error('clean-machine-smoke: could not reserve a loopback port');
  return address.port;
}

/**
 * A slug whose product-derived stable port is free. connect and disconnect compute the port from
 * the slug themselves, so the Refusals leg cannot be handed an arbitrary one; it varies the slug.
 * Stable ports sit inside Linux's ephemeral range, so any single one can be taken on a CI runner.
 */
async function reserveStableSlug(stablePortForSlug) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const slug = attempt === 0 ? JOURNEY_SLUG : `${JOURNEY_SLUG}-${attempt}`;
    const port = stablePortForSlug(slug);
    try {
      await reservePort(port);
      return { slug, port };
    } catch (error) {
      if (error?.code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error('clean-machine-smoke: no free stable port among 20 candidate slugs');
}

async function waitForHealth(port, expectedVersion, hasExited) {
  const deadline = Date.now() + 10_000;
  let lastError;
  while (Date.now() < deadline && !hasExited()) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok) {
        const health = await response.json();
        if (health.status !== 'authorizing') throw new Error(`clean-machine-smoke: no-login proxy is ${health.status}, not authorizing`);
        if (expectedVersion && health.pluginVersion !== expectedVersion) {
          throw new Error(`clean-machine-smoke: proxy expected ${expectedVersion}, got ${health.pluginVersion}`);
        }
        return health;
      }
    } catch (error) {
      if (String(error).includes('no-login proxy')) throw error;
      lastError = error;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  throw new Error(`clean-machine-smoke: proxy did not expose /health on ${port} (last probe: ${lastError?.message ?? 'none'})`);
}

function childExit(child, timeoutMs = 10_000) {
  if (child.exitCode !== null) return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error('clean-machine-smoke: proxy did not exit after managed retire')), timeoutMs);
    child.once('exit', (code, signal) => { clearTimeout(timer); resolvePromise({ code, signal }); });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
  });
}

// Always --staging: the fixture org is not real, so no leg points at production.
export async function startAuthorizingProxy({
  pluginPath, port, homeDir, slug = JOURNEY_SLUG, expectedVersion, reportedVersion, spawnImpl = spawn,
}) {
  const workDir = join(homeDir, 'CynapOperator', slug);
  mkdirSync(workDir, { recursive: true });
  const launcherPath = join(pluginPath, 'bin', 'operator-proxy-launcher.mjs');
  const proxyPath = !reportedVersion && existsSync(launcherPath) ? launcherPath : join(pluginPath, 'bin', 'operator-proxy.mjs');
  const versionArgs = reportedVersion ? ['--plugin-version', reportedVersion] : [];
  const child = spawnImpl(process.execPath, [proxyPath, '--port', String(port), '--staging', '--org-slug', slug, ...versionArgs], {
    cwd: workDir, env: withHome(homeDir, process.env), stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderrTail = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderrTail = (stderrTail + chunk).slice(-2_000); });
  // 'close', not 'exit': it fires once stderr is fully read.
  let closed;
  child.once('close', (code, signal) => { closed = { code, signal }; });
  try {
    await waitForHealth(port, expectedVersion, () => closed !== undefined);
  } catch (error) {
    const state = closed ? `exited with code ${closed.code}, signal ${closed.signal}` : 'still running';
    if (!closed) {
      child.kill('SIGKILL');
      await childExit(child);
    }
    throw new Error(`${error.message}; proxy ${state}; stderr: ${stderrTail.trim() || '(empty)'}`, { cause: error });
  }
  return { child, slug, port, workDir, proxyPath };
}

async function retireProxy(proxy) {
  const noncePath = join(proxy.workDir, '.operator-control');
  const nonce = readFileSync(noncePath, 'utf8').trim();
  if (!nonce) throw new Error(`clean-machine-smoke: proxy control nonce missing at ${noncePath}`);
  const response = await fetch(`http://127.0.0.1:${proxy.port}/disconnect`, {
    method: 'POST', headers: { 'x-cynap-operator-control': nonce }, signal: AbortSignal.timeout(10_000),
  });
  const outcome = await response.json();
  if (!response.ok || outcome.stopped !== true || outcome.credentialRevoked !== true) {
    throw new Error(`clean-machine-smoke: managed proxy retire failed: ${JSON.stringify(outcome)}`);
  }
  await childExit(proxy.child);
  return outcome;
}

async function stopOwnedProxy(proxy) {
  if (!proxy?.child || proxy.child.exitCode !== null) return;
  try {
    await retireProxy(proxy);
  } catch {
    proxy.child.kill('SIGTERM');
    await childExit(proxy.child, 2_000).catch(() => proxy.child.kill('SIGKILL'));
  }
}

function writeLaunchRecord(proxy) {
  const record = {
    slug: proxy.slug, env: 'staging', authMode: 'interactive', port: proxy.port,
    proxyArgv: [proxy.proxyPath, '--port', String(proxy.port), '--staging', '--org-slug', proxy.slug],
    launchCommand: `node ${proxy.proxyPath} --port ${proxy.port} --staging --org-slug ${proxy.slug}`,
  };
  writeFileSync(join(proxy.workDir, 'proxy-launch.json'), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

async function runInstallCurrentLeg(ctx) {
  return withFreshHome(async (homeDir) => {
    const env = withHome(homeDir, ctx.baseEnv);
    const current = installPinnedTag({ tag: `v${ctx.currentVersion}`, expectedVersion: ctx.currentVersion, homeDir, env, ...ctx });
    assertInstalledTreeDigests({ installedPath: current.installPath, mirrorDir: ctx.mirrorDir });
  });
}

async function runUpgradeLeg(ctx, tag) {
  return withFreshHome(async (homeDir) => {
    const env = withHome(homeDir, ctx.baseEnv);
    const oldVersion = tag.slice(1);
    const old = installPinnedTag({ tag, expectedVersion: oldVersion, homeDir, env, ...ctx });
    const port = await reservePort();
    let oldProxy;
    let currentProxy;
    try {
      oldProxy = await startAuthorizingProxy({ pluginPath: old.installPath, port, homeDir });
      removeMarketplace({ env, ...ctx });
      const current = installPinnedTag({ tag: `v${ctx.currentVersion}`, expectedVersion: ctx.currentVersion, homeDir, env, ...ctx });
      assertInstalledTreeDigests({ installedPath: current.installPath, mirrorDir: ctx.mirrorDir });
      await retireProxy(oldProxy);
      currentProxy = await startAuthorizingProxy({ pluginPath: current.installPath, port, homeDir, expectedVersion: ctx.currentVersion });
      const launch = writeLaunchRecord(currentProxy);
      if (launch.proxyArgv.includes('--plugin-version')) {
        throw new Error('clean-machine-smoke: launch record persists a plugin version instead of letting the launcher reread it');
      }
      if (oldProxy.child.exitCode === null || currentProxy.child.exitCode !== null) {
        throw new Error('clean-machine-smoke: handover did not leave exactly one owned proxy process');
      }
    } finally {
      await stopOwnedProxy(currentProxy);
      await stopOwnedProxy(oldProxy);
    }
  });
}

export async function runRefusalsLeg(ctx) {
  return withFreshHome(async (homeDir) => {
    const env = withHome(homeDir, ctx.baseEnv);
    const installed = installPinnedTag({ tag: `v${ctx.currentVersion}`, expectedVersion: ctx.currentVersion, homeDir, env, ...ctx });
    const connectPath = join(installed.installPath, 'bin', 'cynap-connect.mjs');
    const disconnectPath = join(installed.installPath, 'bin', 'cynap-disconnect.mjs');
    const hookPath = join(installed.installPath, 'hooks', 'session-start.sh');
    const { stablePortForSlug } = await import(pathToFileURL(join(installed.installPath, 'lib', 'connect.mjs')).href);
    const { slug, port } = await reserveStableSlug(stablePortForSlug);
    let proxy;
    try {
      proxy = await startAuthorizingProxy({ pluginPath: installed.installPath, port, homeDir, slug: 'different-org', expectedVersion: ctx.currentVersion });
      // A port already serving a DIFFERENT org is connect.mjs's own conflict
      // refusal (spec §5.2) — "identity mismatch" is a distinct guard inside
      // operator-disconnect.mjs, reached only during an explicit disconnect's
      // nonce/identity check, never during a fresh connect against an occupied
      // port. Assert the refusal connect.mjs actually emits.
      expectCommandFailure(() => commandOutput(ctx.execFileSyncImpl, process.execPath, [connectPath, slug, '--staging'], { env }), /port already serving org/);
      await stopOwnedProxy(proxy); proxy = undefined;

      // Direct launch supplies a future health version without inventing a future package.
      proxy = await startAuthorizingProxy({ pluginPath: installed.installPath, port, homeDir, slug, expectedVersion: '999.0.0', reportedVersion: '999.0.0' });
      expectCommandFailure(() => commandOutput(ctx.execFileSyncImpl, process.execPath, [connectPath, slug, '--staging'], { env }), /reload-plugins/);
      await stopOwnedProxy(proxy); proxy = undefined;

      proxy = await startAuthorizingProxy({ pluginPath: installed.installPath, port, homeDir, slug, expectedVersion: ctx.currentVersion });
      const noncePath = join(proxy.workDir, '.operator-control');
      rmSync(noncePath, { force: true });
      expectCommandFailure(
        () => commandOutput(ctx.execFileSyncImpl, process.execPath, [disconnectPath, slug], { env }),
        /\.operator-control.*restore the control file/i
      );
      writeLaunchRecord(proxy);
      writeFileSync(
        join(proxy.workDir, '.mcp.json'),
        `${JSON.stringify({ mcpServers: { 'cynap-operator': { type: 'http', url: `http://127.0.0.1:${port}/mcp` } } })}\n`
      );
      const marker = join(proxy.workDir, 'self-heal-ran');
      const launchPath = join(proxy.workDir, 'proxy-launch.json');
      const launch = JSON.parse(readFileSync(launchPath, 'utf8'));
      writeFileSync(launchPath, `${JSON.stringify({ ...launch, launchCommand: `touch ${marker}` })}\n`);
      commandOutput(ctx.execFileSyncImpl, 'bash', [hookPath], { env, input: JSON.stringify({ cwd: proxy.workDir }) });
      if (existsSync(marker)) throw new Error('clean-machine-smoke: SessionStart self-heal ran despite a live lease');
    } finally {
      await stopOwnedProxy(proxy);
    }
  });
}

/**
 * The installed App template CLI, run as an operator runs it: `list` must name a template, and
 * `apply --dry-run` over a pull-shaped directory must plan the schema step and write nothing.
 * Exported so the unit suite runs the same probe against the source tree.
 */
export function runAppTemplateProbe({ pluginPath, execFileSyncImpl = execFileSync, env = process.env }) {
  const bin = join(pluginPath, 'bin', 'cynap-app-template.mjs');
  const listed = commandOutput(execFileSyncImpl, process.execPath, [bin, 'list'], { env });
  const appId = 'pipeline-crm';
  if (!listed.split('\n').some((line) => line.startsWith(`${appId}\t`))) {
    throw new Error(`clean-machine-smoke: cynap-app-template list did not include ${appId}: ${JSON.stringify(listed)}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'cynap-app-template-probe-'));
  try {
    const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
    const files = {
      'context/schema.json': json({ version: '2.0', org_slug: JOURNEY_SLUG, entities: [], relationships: [] }),
      'solutions.json': json([]),
      'portal/config.json': json({ version: '2.0', orgSlug: JOURNEY_SLUG, recordApps: [] }),
    };
    const hashes = {};
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
      hashes[path] = createHash('sha256').update(text).digest('hex');
    }
    mkdirSync(join(dir, '.cynap'));
    writeFileSync(join(dir, '.cynap', 'state.json'), json({ org: JOURNEY_SLUG, base: 'probe-parent', files: hashes }));
    const probeEnv = { ...env };
    delete probeEnv.CYNAP_OPERATOR_ORG;
    const output = commandOutput(execFileSyncImpl, process.execPath, [bin, 'apply', appId, '--expect', appId, '--org', JOURNEY_SLUG, '--dry-run', '--dir', dir], { env: probeEnv, cwd: dir });
    const report = JSON.parse(output);
    if (report.ok !== true || report.step?.effect !== 'schema' || report.parent !== 'probe-parent') {
      throw new Error(`clean-machine-smoke: apply --dry-run did not plan the schema step: ${output}`);
    }
    for (const [path, text] of Object.entries(files)) {
      if (readFileSync(join(dir, path), 'utf8') !== text) throw new Error(`clean-machine-smoke: apply --dry-run wrote ${path}`);
    }
    return { appId, report };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runAppTemplateLeg(ctx) {
  return withFreshHome(async (homeDir) => {
    const env = withHome(homeDir, ctx.baseEnv);
    const installed = installPinnedTag({ tag: `v${ctx.currentVersion}`, expectedVersion: ctx.currentVersion, homeDir, env, ...ctx });
    runAppTemplateProbe({ pluginPath: installed.installPath, execFileSyncImpl: ctx.execFileSyncImpl, env });
  });
}

/**
 * The installed explainer renderer, on its shipped sample. A machine without the browser or ffmpeg is
 * reported as NOT RUN, unless CYNAP_EXPLAINER_REQUIRED=1 says the machine was prepared for it.
 */
export function runExplainerProbe({ pluginPath, execFileSyncImpl = execFileSync, env = process.env }) {
  const renderer = join(pluginPath, 'explainer', 'render.mjs');
  const last = (text) => JSON.parse(String(text).trim().split('\n').at(-1));
  const call = (args) => {
    try {
      return last(execFileSyncImpl(process.execPath, [renderer, ...args], { env, encoding: 'utf8', timeout: 10 * 60_000, stdio: ['ignore', 'pipe', 'pipe'] }));
    } catch (error) {
      if (!error.stdout) throw error;
      return last(error.stdout);
    }
  };
  const ready = call(['--check']);
  if (ready.code === 'toolchain_missing' && env.CYNAP_EXPLAINER_REQUIRED !== '1') throw new NotRun(ready.message);
  if (ready.ok !== true) throw new Error(`clean-machine-smoke: the explainer renderer is not ready: ${JSON.stringify(ready)}`);
  const out = mkdtempSync(join(tmpdir(), 'cynap-explainer-probe-'));
  try {
    const result = call(['--storyboard', join(pluginPath, 'explainer', 'sample', 'storyboard.json'), '--out', out]);
    if (result.ok !== true) throw new Error(`clean-machine-smoke: the shipped sample did not render: ${JSON.stringify(result)}`);
    const marks = readFileSync(join(out, 'video.mp4'), 'latin1').split('Made with AI').length - 1;
    if (marks !== 1) throw new Error(`clean-machine-smoke: the rendered video carries ${marks} AI marks, expected 1`);
    if (!readFileSync(join(out, 'captions.vtt'), 'utf8').startsWith('WEBVTT\n')) throw new Error('clean-machine-smoke: the render has no captions');
    return result;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

async function runExplainerLeg(ctx) {
  return withFreshHome(async (homeDir) => {
    const env = withHome(homeDir, ctx.baseEnv);
    const installed = installPinnedTag({ tag: `v${ctx.currentVersion}`, expectedVersion: ctx.currentVersion, homeDir, env, ...ctx });
    runExplainerProbe({ pluginPath: installed.installPath, execFileSyncImpl: ctx.execFileSyncImpl, env });
  });
}

// The self-update leg only asserts against a previous tag whose OWN published self-update
// plan is complete. Older tags ship working `plugin_outdated` detection but
// their uninstall of the legacy `cynap-plugins` marketplace fails closed when
// that marketplace was never installed (the common case since the rename), and
// that is baked into an immutable already-published tag no later fix can
// repair. An unrepairable old self-update is NOT RUN, not a failure.
export const SELF_UPDATE_CAPABLE_SINCE = '0.15.2';

/** Returns the NOT RUN reason for the self-update leg, or null when it must execute for real. */
export function autonomousUpdateLegSkipReason(previousTag, previousTagProxySource) {
  if (!previousTagProxySource.includes('plugin_outdated') || !previousTagProxySource.includes('PLUGIN_SELF_UPDATE_ARGV')) {
    return 'previous tag predates the §5.3 self-update';
  }
  if (compareVersions(previousTag.slice(1), SELF_UPDATE_CAPABLE_SINCE) < 0) {
    return `previous tag ${previousTag} predates self-update fix ${SELF_UPDATE_CAPABLE_SINCE}`;
  }
  return null;
}

function clonePreviousTag(ctx, tag) {
  const dir = mkdtempSync(join(tmpdir(), 'cynap-operator-old-tag-'));
  try {
    commandOutput(ctx.execFileSyncImpl, ctx.gitBin, ['clone', '--depth', '1', '--branch', tag, `https://github.com/${ctx.mirrorRepo}.git`, dir], {});
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * The seam between the PREVIOUS tag's `handlePluginOutdated` and its own
 * `runPluginSelfUpdate`. It must forward EVERY option its caller supplies.
 *
 * This seam used to destructure only `{ out }`, silently dropping the
 * `minimum` that `handlePluginOutdated` passes (`runUpdate({ minimum, out })`).
 * The previous proxy's `runPluginSelfUpdate` then compared the final
 * `claude plugin list --json` against `undefined` and returned
 * `verification_failed` — AFTER a completely successful update. That reddened
 * main on 2026-09-17 and stopped the deploy train.
 *
 * It stayed invisible for two independent reasons, which is why it is exported
 * and pinned by a test rather than inlined: (1) the self-update carve-out skipped this
 * leg entirely, exactly while the previous tag was the one the carve-out excused,
 * and (2) a unit test that calls `runPluginSelfUpdate` DIRECTLY always supplies a
 * minimum, so it can never reach this seam's defect.
 */
export function makePreviousTagRunUpdate({ oldProxy, env, execFileSyncImpl }) {
  return (options) => oldProxy.runPluginSelfUpdate({
    ...options,
    execFileImpl: (binary, argv) => commandOutput(execFileSyncImpl, binary, argv, { env }),
  });
}

async function runAutonomousUpdateLeg(ctx, previousTag) {
  const previousDir = clonePreviousTag(ctx, previousTag);
  try {
    const source = readFileSync(join(previousDir, 'bin', 'operator-proxy.mjs'), 'utf8');
    const skipReason = autonomousUpdateLegSkipReason(previousTag, source);
    if (skipReason) throw new NotRun(skipReason);
    await withFreshHome(async (homeDir) => {
      const env = withHome(homeDir, ctx.baseEnv);
      const oldVersion = previousTag.slice(1);
      const old = installPinnedTag({ tag: previousTag, expectedVersion: oldVersion, homeDir, env, ...ctx });
      // The old proxy's own updater refreshes a normal marketplace source. It
      // must not keep the deliberately tag-pinned source the other legs use.
      removeMarketplace({ env, ...ctx });
      commandOutput(ctx.execFileSyncImpl, ctx.claudeBin, ['plugin', 'marketplace', 'add', `https://github.com/${ctx.mirrorRepo}.git`], { env });
      const oldProxy = await import(pathToFileURL(join(old.installPath, 'bin', 'operator-proxy.mjs')).href);
      const fixture = JSON.stringify({ ok: false, code: 'plugin_outdated', minimum: ctx.currentVersion });
      const refusal = oldProxy.detectPluginOutdated(fixture);
      if (!refusal || refusal.minimum !== ctx.currentVersion) {
        throw new Error('clean-machine-smoke: local plugin_outdated fixture was not recognized by the previous proxy');
      }
      const lines = [];
      // Awaited: a previous tag may return the outcome directly or, from the async self-update on, a promise.
      const outcome = await oldProxy.handlePluginOutdated({
        minimum: refusal.minimum,
        pluginVersion: oldVersion,
        guard: oldProxy.createPluginSelfUpdateGuard(),
        launchRecord: { proxyArgv: [join(old.installPath, 'bin', 'operator-proxy-launcher.mjs')], launchCommand: 'true' },
        runUpdate: makePreviousTagRunUpdate({ oldProxy, env, execFileSyncImpl: ctx.execFileSyncImpl }),
        readInstalled: () => assertInstalledPlugin({
          records: listInstalled({ claudeBin: ctx.claudeBin, execFileSyncImpl: ctx.execFileSyncImpl, env }),
          expectedVersion: ctx.currentVersion,
          homeDir,
        }).version,
        out: { write: (line) => lines.push(line) },
      });
      if (outcome !== 'ready_to_restart') {
        // The proxy's narration is the ONLY record of which update step no-opped: it
        // is written to the captured `out` above, so unless it is echoed here the CI
        // log shows just the raw CLI error and cannot name the failing step — which is
        // exactly the dead end main hit on 2026-09-17, when the gate correctly refused
        // an update that had not landed and the log could not say which step no-opped.
        // The post-attempt `plugin list` is the other half: it names the version the
        // machine is actually left on, which separates "the update no-opped" from "the
        // plugin was never installed under the resolved id".
        const narration = lines.join('').trim();
        let installedAfter;
        try {
          installedAfter = JSON.stringify(
            listInstalled({ claudeBin: ctx.claudeBin, execFileSyncImpl: ctx.execFileSyncImpl, env })
          );
        } catch (error) {
          installedAfter = `<plugin list failed: ${error instanceof Error ? error.message : String(error)}>`;
        }
        throw new Error(
          `clean-machine-smoke: recorded plugin_outdated fixture did not authorize restart (${outcome}); ` +
            `plugin list after the attempt: ${installedAfter}; ` +
            `self-update narration: ${narration || '<none>'}`
        );
      }
      if (!lines.join('').includes(`-> ${ctx.currentVersion}`)) {
        throw new Error('clean-machine-smoke: self-update did not report the current plugin version');
      }
    });
  } finally {
    rmSync(previousDir, { recursive: true, force: true });
  }
}

export async function runPostPublishCleanMachineJourney({
  currentVersion,
  mirrorDir,
  mirrorRepo = 'Cynap-ai/cynap-operator-plugin',
  claudeBin = 'claude',
  gitBin = 'git',
  execFileSyncImpl = execFileSync,
  baseEnv = process.env,
  stdout = process.stdout,
} = {}) {
  if (!semverParts(currentVersion ?? '')) throw new Error('clean-machine-smoke: currentVersion must be stable semver');
  if (!mirrorDir) throw new Error('clean-machine-smoke: mirrorDir is required');
  const ctx = { currentVersion, mirrorDir, mirrorRepo, claudeBin, gitBin, execFileSyncImpl, baseEnv };
  const remoteTags = commandOutput(execFileSyncImpl, gitBin, ['ls-remote', '--tags', `https://github.com/${mirrorRepo}.git`], {});
  const tags = remoteTags.split('\n').map((line) => line.split('\t')[1]?.replace('refs/tags/', '').replace(/\^\{\}$/, '')).filter(Boolean);
  const previousTag = selectPreviousReleaseTag(tags, currentVersion);
  if (!previousTag) throw new Error(`clean-machine-smoke: no previous stable tag exists before v${currentVersion}`);
  const legs = [
    ['Install current tag', () => runInstallCurrentLeg(ctx)],
    ['Upgrade from previous tag', () => runUpgradeLeg(ctx, previousTag)],
    ['Refusals', () => runRefusalsLeg(ctx)],
    ['Autonomous self-update', () => runAutonomousUpdateLeg(ctx, previousTag)],
    ['App template CLI', () => runAppTemplateLeg(ctx)],
    ['Explainer render', () => runExplainerLeg(ctx)],
  ];
  const failed = [];
  for (const [name, run] of legs) {
    try {
      await run();
      stdout.write(`[clean-machine-smoke] PASS — ${name}\n`);
    } catch (error) {
      if (error instanceof NotRun) {
        const message = `NOT RUN (${error.message})`;
        annotation(stdout, 'warning', `Clean-machine: ${name}`, message);
        stdout.write(`[clean-machine-smoke] ${name}: ${message}\n`);
      } else {
        const message = error instanceof Error ? error.message : String(error);
        annotation(stdout, 'error', `Clean-machine: ${name}`, message);
        failed.push(`${name}: ${message}`);
      }
    }
  }
  if (failed.length > 0) throw new Error(`clean-machine-smoke: ${failed.join('; ')}`);
}

export async function runCleanMachineSmoke({
  sourceDir,
  execFileSyncImpl = execFileSync,
  stdout = process.stdout,
} = {}) {
  let projectTree;
  let pluginRoot;
  try {
    ({ projectTree, PLUGIN_ROOT: pluginRoot } = await import('./mirror-projection.mjs'));
  } catch {
    throw new Error(
      'clean-machine-smoke: the local projection machinery is not present in this tree — run this from the monorepo source tree, or use --post-publish against a published mirror'
    );
  }
  const resolvedSourceDir = sourceDir ?? pluginRoot;
  const destDir = mkdtempSync(join(tmpdir(), 'cynap-clean-machine-smoke-'));
  try {
    // This leg publishes nothing, so the source baseline is version enough and needs no network.
    const { version } = JSON.parse(readFileSync(join(resolvedSourceDir, '.claude-plugin', 'plugin.json'), 'utf8'));
    projectTree({ sourceDir: resolvedSourceDir, destDir, version });
    const probePath = join(destDir, 'scripts', 'version-probe.mjs');
    execFileSyncImpl(process.execPath, [probePath], { cwd: destDir, stdio: 'inherit' });
    stdout.write(`[clean-machine-smoke] PASS — the projected mirror at ${destDir} passed its own shipped version-probe.mjs\n`);
  } finally {
    rmSync(destDir, { recursive: true, force: true });
  }
}

/**
 * The post-publish journey at PR time, against the LOCAL projection.
 *
 * Two publishes once failed only after merge: the projected mirror lacked this very script
 * ("Cannot find module '…/mirror/scripts/clean-machine-smoke.mjs'") and the previous tag's
 * self-update returned `verification_failed`. Both are properties of the projected tree, so this
 * projects it with the real publish pipeline and runs the PROJECTED copy of this script's
 * `--post-publish` journey, as the publish job does.
 *
 * The current version is not published yet, so a local clone of the public mirror gets the
 * projection committed and tagged on top, exactly as a publish would, and git's `insteadOf`
 * redirects the public mirror URL to it for every command the journey runs (the CLI's marketplace
 * clones and the previous tag's own self-update included). Previous tags are the real published ones,
 * and the version is the next one after them, so the upgrade leg always moves to a higher release.
 */
const PUBLIC_MIRROR_URL = 'https://github.com/Cynap-ai/cynap-operator-plugin.git';
const JOURNEY_LEGS = 6;

export async function runLocalProjectionJourney({ execFileSyncImpl = execFileSync, stdout = process.stdout } = {}) {
  let publish;
  let releaseVersion;
  try {
    ({ publish } = await import('./publish-public-mirror.mjs'));
    releaseVersion = await import('./release-version.mjs');
  } catch {
    throw new Error('clean-machine-smoke: --local-projection needs the monorepo source tree (the projection machinery is absent)');
  }
  // realpath: under a symlinked tmpdir (macOS /var -> /private/var) the projected script's own
  // entry-point check is false, and it would exit 0 having run nothing.
  const workDir = realpathSync(mkdtempSync(join(tmpdir(), 'cynap-clean-machine-projection-')));
  const destDir = join(workDir, 'projection');
  const mirrorClone = join(workDir, 'mirror.git');
  const git = (args, cwd, env = process.env) => execFileSyncImpl('git', ['-c', 'user.name=clean-machine-smoke', '-c', 'user.email=smoke@localhost', ...args], { cwd, stdio: 'pipe', env });
  // A clean machine has no global or system git config. On a CI runner those carry rewrites such
  // as RunsOn's git-cache (`url.https://github.com/.insteadOf` -> a sticky local proxy), whose
  // cached copy of the mirror can go bad and serve a corrupt pack ("same object appears twice in
  // the pack", main red at 569fd5d1f3). The journey must start from what github.com serves.
  const cleanGitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  try {
    git(['clone', '--quiet', PUBLIC_MIRROR_URL, mirrorClone], workDir, cleanGitEnv);
    const version = releaseVersion.nextVersion(releaseVersion.readMirrorTags(mirrorClone), releaseVersion.readMinCompatibleVersion());
    publish({ destDir, version });
    git(['rm', '-r', '--quiet', '.'], mirrorClone);
    cpSync(destDir, mirrorClone, { recursive: true });
    git(['add', '-A'], mirrorClone);
    git(['commit', '--quiet', '--allow-empty', '-m', `release v${version} (local projection)`], mirrorClone);
    git(['tag', '-a', `v${version}`, '-m', `v${version} (local projection)`], mirrorClone);
    const env = {
      ...process.env,
      // The legs spawn proxies from installs under tmpdir; a symlinked tmpdir breaks their
      // entry-point check the same way, so hand the journey the resolved path.
      TMPDIR: realpathSync(tmpdir()),
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${mirrorClone}.insteadOf`,
      GIT_CONFIG_VALUE_0: PUBLIC_MIRROR_URL,
    };
    let output;
    try {
      output = execFileSyncImpl(
        process.execPath,
        [join(destDir, 'scripts', 'clean-machine-smoke.mjs'), '--post-publish', '--current-version', version, '--mirror-dir', destDir, '--mirror-repo', 'Cynap-ai/cynap-operator-plugin'],
        { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
      );
    } catch (error) {
      stdout.write(failureText(error));
      throw new Error('clean-machine-smoke: the projected post-publish journey failed (see the leg annotations above)');
    }
    stdout.write(output);
    // A pass and a no-op must not look alike: every leg reports PASS or NOT RUN by name.
    const reported = output.split('\n').filter((line) => /^\[clean-machine-smoke\] (PASS — |.+: NOT RUN )/.test(line)).length;
    if (reported < JOURNEY_LEGS) {
      throw new Error(`clean-machine-smoke: the projected journey reported ${reported} of ${JOURNEY_LEGS} legs`);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main(argv = process.argv.slice(2)) {
  try {
    if (argv[0] === '--post-publish') {
      const readOption = (name) => argv[argv.indexOf(name) + 1];
      await runPostPublishCleanMachineJourney({
        currentVersion: readOption('--current-version'),
        mirrorDir: readOption('--mirror-dir'),
        mirrorRepo: readOption('--mirror-repo'),
      });
      return;
    }
    if (argv[0] === '--local-projection') {
      await runLocalProjectionJourney();
      return;
    }
    await runCleanMachineSmoke();
  } catch (err) {
    process.stderr.write(`[clean-machine-smoke] FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
