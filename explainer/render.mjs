#!/usr/bin/env node
// Turns a storyboard and its scenes into one short silent video, its captions and a poster, on this
// machine. It never installs, uploads or contacts anything.
//
//   node explainer/render.mjs --check
//   node explainer/render.mjs --storyboard <file> --out <dir> --stills
//   node explainer/render.mjs --storyboard <file> --out <dir>
//
// --stills draws one picture per scene, and one more just before any piece leaves it, so the scenes can
// be looked at before the full render.
// The last line on stdout is one JSON object. Exit: 0 done, 1 refused, 2 wrong usage, 130/143 stopped.

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startEncoder } from './lib/encode.mjs';
import { ExplainerRefusal } from './lib/refusal.mjs';
import { beforeLeaving, closeBrowser, launchBrowser, openStage, settledTime } from './lib/stage.mjs';
import { CAPS, PROFILE, readStoryboard, toWebVtt } from './lib/storyboard.mjs';
import { resolveToolchain } from './lib/toolchain.mjs';

const RENDER_TIMEOUT_MS = 12 * 60_000;
const USAGE = 'usage: node explainer/render.mjs --check | --storyboard <file> --out <dir> [--stills]';
const EXIT = Object.freeze({ done: 0, refused: 1, usage: 2 });
const SIGNALS = Object.freeze({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 });

export const PARTS = Object.freeze({
  video: { file: 'video.mp4', contentType: 'video/mp4', maxBytes: CAPS.videoBytes },
  captions: { file: 'captions.vtt', contentType: 'text/vtt', maxBytes: CAPS.captionsBytes },
  poster: { file: 'poster.png', contentType: 'image/png', maxBytes: CAPS.posterBytes },
});

export function parseArgs(argv) {
  const opts = { check: false, stills: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check' || arg === '--stills') opts[arg.slice(2)] = true;
    else if ((arg === '--storyboard' || arg === '--out') && argv[i + 1] && !argv[i + 1].startsWith('--')) opts[arg.slice(2)] = argv[i += 1];
    else return null;
  }
  if (opts.check) return argv.length === 1 ? opts : null;
  return opts.storyboard && opts.out ? opts : null;
}

/** What the upload declares for one part. */
function describePart(dir, { file, contentType, maxBytes }) {
  const bytes = readFileSync(join(dir, file));
  if (bytes.length > maxBytes) {
    throw new ExplainerRefusal('part_too_large', `${file} is ${bytes.length} bytes; the limit is ${maxBytes}.`, { next: 'Use fewer pictures or calmer motion, and render again.' });
  }
  return { file, contentType, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

const reviewRefusal = (reviews) => new ExplainerRefusal(
  'scenes_need_fixing', `${reviews.reduce((sum, { findings }) => sum + findings.length, 0)} layout problems. Nothing was rendered.`,
  { next: 'Fix the scenes named below and run the same command again.', details: { scenes: reviews.filter(({ findings }) => findings.length) } },
);

/** Every scene must pass before the first frame is encoded, so a bad scene never costs a full render. */
async function reviewScenes({ stage, storyboard, stillsDir, note }) {
  const reviews = [];
  const stills = [];
  for (const [index, scene] of storyboard.scenes.entries()) {
    const open = await stage.openScene(scene, index);
    try {
      const at = settledTime(scene);
      const settled = await open.review(at);
      const pictures = [{ name: `scene-${index + 1}.png`, at }];
      const gone = [];
      for (const [turn, start] of open.leaves.entries()) {
        const { findings } = await open.review(beforeLeaving(start), start);
        gone.push(...findings.map((finding) => ({ ...finding, atSecond: start })));
        pictures.push({ name: `scene-${index + 1}-leaving-${turn + 1}.png`, at: beforeLeaving(start) });
      }
      const seen = new Set(settled.findings.map(({ code, text }) => `${code}|${text}`));
      const findings = [...settled.findings, ...gone.filter(({ code, text }) => !seen.has(`${code}|${text}`))];
      reviews.push({ scene: index + 1, file: scene.file, ...settled, findings });
      if (stillsDir) for (const picture of pictures) writeFileSync(join(stillsDir, picture.name), await open.still(picture.at));
      stills.push(...pictures.map(({ name }) => name));
      note(`checked scene ${index + 1} of ${storyboard.scenes.length}: ${findings.length} problems`);
    } finally {
      await open.close();
    }
  }
  return { reviews, stills };
}

async function encodeScenes({ stage, storyboard, encoder, posterFile, note }) {
  let drawn = 0;
  let frames = 0;
  for (const [index, scene] of storyboard.scenes.entries()) {
    const open = await stage.openScene(scene, index);
    try {
      const count = scene.seconds * storyboard.fps;
      let current = null;
      for (let i = 0; i < count; i += 1) {
        const next = await open.frame(i / storyboard.fps, i === 0 ? null : (i - 1) / storyboard.fps);
        if (next) { current = next; drawn += 1; }
        await encoder.write(current);
        frames += 1;
      }
      if (index === 0) writeFileSync(posterFile, await open.still(settledTime(scene)));
      note(`rendered scene ${index + 1} of ${storyboard.scenes.length}`);
    } finally {
      await open.close();
    }
  }
  return { frames, drawn };
}

/**
 * Renders into a private folder inside `out` and moves the finished parts at the end. The parts of an
 * earlier render go first, so a refused, failed or stopped one leaves nothing behind that looks finished.
 */
export async function render({ storyboardPath, out, stillsOnly = false, signal, note = () => {}, toolchain, launchOptions }) {
  const started = Date.now();
  const outDir = resolve(out);
  if (!stillsOnly) for (const { file } of Object.values(PARTS)) rmSync(join(outDir, file), { force: true });
  const { root, storyboard } = readStoryboard(storyboardPath);
  const { chromium, ffmpeg, commands } = toolchain ?? await resolveToolchain();
  signal.throwIfAborted();
  mkdirSync(outDir, { recursive: true });
  const work = mkdtempSync(join(outDir, '.render-'));
  let stage;
  let encoder;
  try {
    stage = await openStage({ chromium, commands, root, storyboard, signal, launchOptions });
    const { reviews, stills } = await reviewScenes({ stage, storyboard, stillsDir: stillsOnly ? work : null, note });
    const clean = reviews.every(({ findings }) => findings.length === 0);
    if (stillsOnly) {
      for (const name of stills) renameSync(join(work, name), join(outDir, name));
      return { ok: clean, ...(clean ? {} : { code: 'scenes_need_fixing' }), stills: stills.map((name) => join(outDir, name)), scenes: reviews };
    }
    if (!clean) throw reviewRefusal(reviews);
    encoder = startEncoder({ ffmpeg, fps: storyboard.fps, output: join(work, PARTS.video.file), signal });
    const { frames, drawn } = await encodeScenes({ stage, storyboard, encoder, posterFile: join(work, PARTS.poster.file), note });
    await encoder.finish();
    writeFileSync(join(work, PARTS.captions.file), toWebVtt(storyboard));
    const parts = Object.fromEntries(Object.entries(PARTS).map(([name, part]) => [name, describePart(work, part)]));
    for (const { file } of Object.values(PARTS)) renameSync(join(work, file), join(outDir, file));
    return {
      ok: true, profile: PROFILE, dir: outDir, parts, seconds: storyboard.seconds, fps: storyboard.fps, width: CAPS.width, height: CAPS.height,
      stills_source: storyboard.stillsSource, scenes: storyboard.scenes.length, frames, drawnFrames: drawn, renderSeconds: Math.round((Date.now() - started) / 100) / 10,
    };
  } finally {
    await encoder?.stop();
    await stage?.close();
    rmSync(work, { recursive: true, force: true });
  }
}

export async function main(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const opts = parseArgs(argv);
  if (!opts) { stderr.write(`${USAGE}\n`); return EXIT.usage; }
  const stop = new AbortController();
  let exitCode = null;
  const handlers = Object.entries(SIGNALS).map(([name, code]) => [name, () => {
    exitCode = code;
    stop.abort(new ExplainerRefusal('stopped', `The render was stopped (${name}). Nothing was written.`));
  }]);
  for (const [name, handler] of handlers) process.on(name, handler);
  const timer = setTimeout(() => stop.abort(new ExplainerRefusal('render_timeout', `The render took longer than ${RENDER_TIMEOUT_MS / 60_000} minutes and was stopped.`, {
    next: 'Close other heavy programs, or use fewer or shorter scenes.',
  })), RENDER_TIMEOUT_MS);
  try {
    if (opts.check) {
      const { chromium, ffmpeg, commands } = await resolveToolchain();
      await closeBrowser(await launchBrowser({ chromium, commands }));
      stdout.write(`${JSON.stringify({ ok: true, ready: true, ffmpeg })}\n`);
      return EXIT.done;
    }
    const result = await render({
      storyboardPath: opts.storyboard, out: opts.out, stillsOnly: opts.stills, signal: stop.signal,
      note: (text) => stderr.write(`[explainer] ${text}\n`),
    });
    stdout.write(`${JSON.stringify(result)}\n`);
    return result.ok ? EXIT.done : EXIT.refused;
  } catch (error) {
    const reason = stop.signal.aborted ? stop.signal.reason : error;
    const refusal = reason instanceof ExplainerRefusal ? reason : new ExplainerRefusal('render_failed', String(reason?.stack ?? reason).slice(0, 1500));
    stderr.write(`[explainer] ${refusal.message}${refusal.next ? `\n[explainer] Next: ${refusal.next}` : ''}\n`);
    stdout.write(`${JSON.stringify(refusal)}\n`);
    return exitCode ?? EXIT.refused;
  } finally {
    clearTimeout(timer);
    for (const [name, handler] of handlers) process.off(name, handler);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // exit(), not exitCode: a hung page must not keep this process, or the browser it owns, alive.
  main().then((code) => process.exit(code));
}
