// What the operator's machine must already have. The renderer never installs anything: it names what
// is missing and the exact command that fixes it.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ExplainerRefusal } from './refusal.mjs';

/** The pin fixes the browser build too, which is what makes a rerun byte-identical. */
export const PLAYWRIGHT_CORE_VERSION = '1.59.1';
export const BROWSER_CHANNEL = 'chromium-headless-shell';
export const VIDEO_ENCODER = 'libx264';
const MIN_NODE_MAJOR = 22;

/** Holds node_modules/playwright-core. CYNAP_EXPLAINER_TOOLCHAIN points at a folder that already has it. */
export const toolchainRoot = (env = process.env) => (env.CYNAP_EXPLAINER_TOOLCHAIN
  ? resolve(env.CYNAP_EXPLAINER_TOOLCHAIN)
  : join(homedir(), '.cache', 'cynap-operator', 'explainer'));

const quoted = (path) => `'${path.replaceAll("'", "'\\''")}'`;
export const installCommands = (root, platform = process.platform) => ({
  playwright: `npm install --prefix ${quoted(root)} --no-save --no-audit --no-fund playwright-core@${PLAYWRIGHT_CORE_VERSION}`,
  browser: `node ${quoted(join(root, 'node_modules', 'playwright-core', 'cli.js'))} install ${platform === 'linux' ? '--with-deps ' : ''}${BROWSER_CHANNEL}`,
  ffmpeg: platform === 'darwin' ? 'brew install ffmpeg' : platform === 'win32' ? 'winget install Gyan.FFmpeg' : 'sudo apt-get install -y ffmpeg',
});

/** The first ffmpeg on PATH, as an absolute path, so the render never searches again. */
export function findFfmpeg(env = process.env, platform = process.platform) {
  const name = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  return (env.PATH ?? '').split(delimiter).filter(isAbsolute).map((dir) => join(dir, name)).find((path) => existsSync(path)) ?? null;
}

function hasEncoder(ffmpeg) {
  try {
    return execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').some((line) => line.trim().split(/\s+/)[1] === VIDEO_ENCODER);
  } catch {
    return false;
  }
}

function playwrightVersion(root) {
  try {
    return JSON.parse(readFileSync(join(root, 'node_modules', 'playwright-core', 'package.json'), 'utf8')).version;
  } catch {
    return null;
  }
}

export const missingTool = (missing) => new ExplainerRefusal(
  'toolchain_missing',
  `This machine cannot render an explainer yet. Missing: ${missing.map(({ what }) => what).join('; ')}.`,
  { next: `Run, in this order: ${missing.map(({ run }) => run).join(' && ')}`, details: { missing } },
);

/** Returns the tools, or refuses with one message that lists everything missing at once. */
export async function resolveToolchain({ env = process.env, platform = process.platform, nodeVersion = process.versions.node } = {}) {
  const root = toolchainRoot(env);
  const commands = installCommands(root, platform);
  const missing = [];
  if (Number(nodeVersion.split('.')[0]) < MIN_NODE_MAJOR) {
    missing.push({ what: `Node ${MIN_NODE_MAJOR} or newer (this is ${nodeVersion})`, run: 'install a newer Node from https://nodejs.org' });
  }
  const version = playwrightVersion(root);
  let chromium;
  if (version !== PLAYWRIGHT_CORE_VERSION) {
    missing.push({ what: `playwright-core ${PLAYWRIGHT_CORE_VERSION}${version ? ` (found ${version})` : ''}`, run: commands.playwright });
    missing.push({ what: 'its headless browser', run: commands.browser });
  } else {
    ({ chromium } = await import(pathToFileURL(join(root, 'node_modules', 'playwright-core', 'index.mjs')).href));
  }
  const ffmpeg = findFfmpeg(env, platform);
  if (!ffmpeg) missing.push({ what: 'ffmpeg', run: commands.ffmpeg });
  else if (!hasEncoder(ffmpeg)) missing.push({ what: `an ffmpeg with the ${VIDEO_ENCODER} encoder (${ffmpeg} has none)`, run: commands.ffmpeg });
  if (missing.length) throw missingTool(missing);
  return { chromium, ffmpeg, commands };
}
