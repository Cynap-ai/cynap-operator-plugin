// The browser side: one locked-down headless page per scene, moved to an exact time and photographed.
//
// Scenes are code a model wrote, so a page gets its own folder and the template, and nothing else:
// every request is answered here from those two folders or refused, names do not resolve, everything
// else would have to go through a proxy that does not exist, WebRTC may not send a packet, and the
// browser starts with no environment but PATH. Anything refused fails the render.

import { readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ExplainerRefusal } from './refusal.mjs';
import { reviewScene } from './review.mjs';
import { CAPS, COVERED_LETTERS } from './storyboard.mjs';
import { BROWSER_CHANNEL, missingTool } from './toolchain.mjs';

const TEMPLATE_DIR = fileURLToPath(new URL('../template/', import.meta.url));
export const ORIGIN = 'http://explainer.invalid';
const STEP_TIMEOUT_MS = 30_000;
const CLOSE_TIMEOUT_MS = 10_000;
const MAX_SCENE_FILE_BYTES = 8 * 1024 * 1024;

export const POLICY = [
  "default-src 'self' 'unsafe-inline' data:", "connect-src 'none'", "frame-src 'none'", "worker-src 'none'",
  "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');

const CONTENT_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2',
});
/** A picture of the product. A scene may use one only when the storyboard says where stills come from. */
const STILL_EXTENSIONS = new Set(['.png', '.jpg', '.webp']);

export const LAUNCH_ARGS = Object.freeze([
  // Isolation. The proxy address has no listener and loopback is not exempt, so nothing gets past it.
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
  // Neither the page policy nor request routing covers WebRTC. This does: no packet leaves.
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-quic', '--disable-background-networking',
  // Same pixels on every run. The first line makes a picture wait for finished drawing: without it,
  // a frame taken while something moves can differ by a shade between two runs.
  '--run-all-compositor-stages-before-draw', '--disable-new-content-rendering-timeout', '--disable-threaded-animation',
  '--disable-threaded-scrolling', '--disable-checker-imaging', '--disable-partial-raster',
  '--force-color-profile=srgb', '--font-render-hinting=none', '--disable-lcd-text', '--disable-gpu', '--hide-scrollbars',
  // Bounded memory for scene scripts.
  '--js-flags=--max-old-space-size=512',
]);

/** Runs in every page before the scene. Clocks and chance would make two renders differ. */
function lockPage() {
  const never = (name) => () => { throw new Error(`explainer: ${name} is not allowed in a scene. Move things with CSS animations or window.seek(t).`); };
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback']) window[name] = never(name);
  Math.random = never('Math.random');
  Date.now = never('Date.now');
  Performance.prototype.now = never('performance.now');
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport', 'open']) {
    Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
  }
}

/** Rejects when `work` takes longer than one step may, or when the whole render is stopped. */
function bounded(work, signal, what, ms = STEP_TIMEOUT_MS) {
  let timer;
  let onAbort;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ExplainerRefusal('scene_timeout', `${what} did not finish in ${ms / 1000} seconds.`, {
      next: 'Look for an endless loop in the scene script.',
    })), ms);
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([work, limit]).finally(() => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); });
}

/** Pure but for the disk: the real file for a request, or null. A link that leaves the folder is refused. */
export function resolveRequest(url, roots) {
  let parsed;
  let path;
  try {
    parsed = new URL(url);
    path = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (parsed.origin !== ORIGIN || path.includes('\0')) return null;
  const mount = Object.keys(roots).find((prefix) => path.startsWith(prefix));
  if (!mount) return null;
  const root = realpathSync(roots[mount]);
  try {
    const file = realpathSync(resolve(root, `.${sep}${path.slice(mount.length)}`));
    const info = statSync(file);
    if (!file.startsWith(root + sep) || !info.isFile() || info.size > MAX_SCENE_FILE_BYTES) return null;
    return CONTENT_TYPES[extname(file)] ? file : null;
  } catch {
    return null;
  }
}

/** Runs in the page: puts every animation and every scripted value at exactly `t` seconds. */
function seekPage(t) {
  window.explainerSeek?.(t);
  window.seek?.(t);
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = t * 1000;
  }
}

/** Runs in the page: the spans of time in which anything moves, or null when a scene scripts its own. */
function motionSpans() {
  if (typeof window.seek === 'function') return null;
  const spans = document.getAnimations().map((animation) => {
    const { delay, endTime } = animation.effect.getComputedTiming();
    return [delay / 1000, endTime / 1000];
  });
  return [...spans, ...(window.explainerSpans ?? [])];
}

/** Runs in the page: the seconds at which a `data-out` piece starts to leave, each once, in order. */
function departures(seconds) {
  const starts = document.getAnimations().filter((animation) => animation.animationName === 'depart')
    .map((animation) => animation.effect.getComputedTiming().delay / 1000);
  return [...new Set(starts)].filter((start) => start < seconds).sort((a, b) => a - b);
}

/** Pure: does anything change between the previous frame and this one? */
export const movesBetween = (spans, from, to) => spans === null || spans.some(([start, end]) => start < to && end > from);

/** Starts the locked-down browser, or says how to install it. */
export async function launchBrowser({ chromium, commands, launchOptions = {} }) {
  try {
    return await chromium.launch({
      channel: BROWSER_CHANNEL, chromiumSandbox: true, env: { PATH: '/usr/bin:/bin' }, args: [...LAUNCH_ARGS], timeout: STEP_TIMEOUT_MS,
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, ...launchOptions,
    });
  } catch (error) {
    if (/Executable doesn't exist|is not found at/i.test(error.message)) throw missingTool([{ what: 'the headless browser', run: commands.browser }]);
    throw new ExplainerRefusal('browser_failed', `The headless browser did not start: ${error.message.split('\n')[0]}`, {
      next: `Reinstall it: ${commands.browser}`, details: { log: error.message.slice(-1500) },
    });
  }
}

/** A hung page cannot hold this up: past the limit the caller exits, and playwright kills the process then. */
export async function closeBrowser(browser) {
  let timer;
  await Promise.race([browser.close(), new Promise((done) => { timer = setTimeout(done, CLOSE_TIMEOUT_MS); })]);
  clearTimeout(timer);
}

export async function openStage({ chromium, commands, root, storyboard, signal, launchOptions }) {
  const roots = { '/scene/': root, '/template/': TEMPLATE_DIR };
  // With no declared stills, a picture packed into the page is refused like a picture file.
  const policy = storyboard.stillsSource === 'none' ? `${POLICY}; img-src 'self'` : POLICY;
  const browser = await launchBrowser({ chromium, commands, launchOptions });

  const openScene = async (scene, index) => {
    const problems = [];
    const context = await browser.newContext({
      viewport: { width: CAPS.width, height: CAPS.height }, deviceScaleFactor: 1, serviceWorkers: 'block', acceptDownloads: false,
      locale: 'en-GB', timezoneId: 'UTC', colorScheme: 'light', reducedMotion: 'no-preference',
    });
    await context.addInitScript(lockPage);
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      const file = resolveRequest(url, roots);
      if (file && storyboard.stillsSource === 'none' && STILL_EXTENSIONS.has(extname(file))) {
        problems.push(`uses the picture ${url.slice(ORIGIN.length)}, but the storyboard says stills_source is "none"`);
        return route.abort();
      }
      if (!file) {
        problems.push(`asked for ${url.slice(0, 200)}, which is not a file in its own folder`);
        return route.abort();
      }
      return route.fulfill({ body: readFileSync(file), contentType: CONTENT_TYPES[extname(file)], headers: { 'content-security-policy': policy } });
    });
    const page = await context.newPage();
    page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text().slice(0, 300)); });
    page.on('pageerror', (error) => problems.push(String(error.message).slice(0, 300)));
    page.on('crash', () => problems.push('crashed the browser page'));
    page.on('dialog', (dialog) => { problems.push('opened a dialog'); void dialog.dismiss().catch((error) => problems.push(error.message)); });
    const check = () => {
      if (problems.length) {
        throw new ExplainerRefusal('scene_refused', `Scene ${index + 1} (${scene.file}): ${problems[0].trim().replace(/\.+$/, '')}.`, {
          next: 'Fix the scene. It may use only its own folder, the template and motion that follows the frame time.', details: { problems: problems.slice(0, 10) },
        });
      }
    };
    const step = async (work, what) => {
      try {
        const value = await bounded(work, signal, `Scene ${index + 1} (${scene.file}): ${what}`);
        check();
        return value;
      } catch (error) {
        if (!(error instanceof ExplainerRefusal) && !signal.aborted) problems.push(String(error.message).split('\n')[0].slice(0, 300));
        check();
        throw error;
      }
    };
    const query = new URLSearchParams({ title: storyboard.title, seconds: String(scene.seconds), last: String(index === storyboard.scenes.length - 1) });
    const url = `${ORIGIN}/scene/${scene.file}?${query}`;
    await step(page.goto(url, { waitUntil: 'load' }), 'loading');
    await step(page.evaluate(() => document.fonts.ready.then(() => null)), 'loading its fonts');
    page.on('framenavigated', () => problems.push('tried to leave its own page'));
    if (!await step(page.evaluate(() => Boolean(window.explainerSeek)), 'starting')) problems.push('does not load /template/explainer.mjs');
    check();
    const session = await context.newCDPSession(page);
    const spans = await step(page.evaluate(motionSpans), 'reading its motion');
    const leaves = await step(page.evaluate(departures, scene.seconds), 'reading what leaves');
    const capture = async (t, optimizeForSpeed) => {
      await step(page.evaluate(seekPage, t), `moving to ${t.toFixed(2)} s`);
      const { data } = await step(session.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed }), `drawing ${t.toFixed(2)} s`);
      return Buffer.from(data, 'base64');
    };
    return {
      /** The PNG at `t`, or null when nothing moved since `from`. */
      frame: async (t, from) => (from !== null && !movesBetween(spans, from, t) ? null : capture(t, true)),
      still: (t) => capture(t, false),
      /** When a piece starts to leave, so a later frame no longer shows it. */
      leaves,
      review: async (t, leavingAt = null) => {
        await step(page.evaluate(seekPage, t), `moving to ${t.toFixed(2)} s`);
        return step(page.evaluate(reviewScene, { seconds: scene.seconds, settledAt: t, letters: COVERED_LETTERS, leavingAt }), 'checking its layout');
      },
      close: () => context.close(),
    };
  };

  return { openScene, close: () => closeBrowser(browser) };
}

/** When the scene has settled: everything has arrived and nothing has started to leave. */
export const settledTime = ({ seconds }) => seconds - 0.5;
/** The last moment a leaving piece is still whole. */
export const beforeLeaving = (start) => Math.max(0, start - 0.01);
