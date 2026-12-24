// The storyboard: what one explainer contains, checked before any browser starts. Its captions are
// the only source of captions.vtt, so the text on the Owner's page and the plan cannot drift apart.

import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { ExplainerRefusal } from './refusal.mjs';

export const PROFILE = 'explainer-video/v1';
/** What the platform admits for this profile. The renderer refuses first, so no render is wasted. */
export const CAPS = Object.freeze({
  width: 1920, height: 1080, maxSeconds: 90, minFps: 24, maxFps: 60,
  videoBytes: 25 * 1024 * 1024, captionsBytes: 64 * 1024, posterBytes: 2 * 1024 * 1024,
});
export const SCENES = Object.freeze({ min: 4, max: 8, minSeconds: 7, maxSeconds: 10 });
/** A caption is read while the scene moves, so it gets a slower pace than body text. */
export const CAPTION = Object.freeze({ maxChars: 130, maxCharsPerSecond: 15 });
export const STILLS_SOURCES = Object.freeze(['none', 'fixture_render']);
/**
 * English and other Latin letters: what template/explainer.css maps onto the bundled fonts. The scenes and
 * the captions both keep to it, and the platform refuses captions outside it.
 */
export const COVERED_LETTERS = /^[\u0304\u0308\u0329\u0000-\u02ff\u1d00-\u1dbf\u1e00-\u1e9f\u1ef2-\u1eff\u2000-\u206f\u20a0-\u20c4\u2113\u2122\u2191\u2193\u2212\u2215]*$/u;
const DEFAULT_FPS = 30;
const MAX_STORYBOARD_BYTES = 64 * 1024;

const TOP_KEYS = new Set(['title', 'fps', 'stills_source', 'scenes']);
const SCENE_KEYS = new Set(['file', 'seconds', 'caption']);
const SCENE_FILE = /^[a-z0-9][a-z0-9-]*\.html$/;

const refuse = (message, details) => {
  throw new ExplainerRefusal('storyboard_invalid', message, { next: 'Fix the storyboard and run the same command again.', details });
};

function checkKeys(value, allowed, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) refuse(`${where} must be an object.`);
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length) refuse(`${where} has unknown keys: ${unknown.join(', ')}.`);
}

/** Captions are plain text: one line, no markup, nothing that could end a cue early. */
export function captionProblem(caption, seconds) {
  if (typeof caption !== 'string' || !caption.trim()) return 'is missing';
  if (caption !== caption.trim() || /[\r\n\t]/.test(caption)) return 'must be one line without spaces at the ends';
  if (/[<&]/.test(caption) || caption.includes('-->')) return 'must not contain <, & or -->. Write "and" instead of &';
  if (!COVERED_LETTERS.test(caption)) return 'has letters a video cannot show yet. Write it in English: only Latin letters work for now';
  if (caption.length > CAPTION.maxChars) return `has ${caption.length} characters; the limit is ${CAPTION.maxChars}`;
  if (caption.length > seconds * CAPTION.maxCharsPerSecond) {
    return `has ${caption.length} characters for ${seconds} seconds, too fast to read. Shorten it or give the scene more time`;
  }
  return null;
}

/** Pure: the checked storyboard, or a refusal that names the scene. */
export function parseStoryboard(value) {
  checkKeys(value, TOP_KEYS, 'The storyboard');
  const { title, fps = DEFAULT_FPS, stills_source: stillsSource, scenes } = value;
  if (typeof title !== 'string' || !title.trim() || title.length > 60) refuse('title must be 1 to 60 characters: the name of the Change.');
  if (!Number.isInteger(fps) || fps < CAPS.minFps || fps > CAPS.maxFps) refuse(`fps must be a whole number from ${CAPS.minFps} to ${CAPS.maxFps}.`);
  if (!STILLS_SOURCES.includes(stillsSource)) {
    refuse('stills_source must be "none" (drawn scenes only) or "fixture_render" (pictures of a Fixture render).');
  }
  if (!Array.isArray(scenes) || scenes.length < SCENES.min || scenes.length > SCENES.max) {
    refuse(`An explainer has ${SCENES.min} to ${SCENES.max} scenes.`);
  }
  scenes.forEach((scene, index) => {
    const where = `Scene ${index + 1}`;
    checkKeys(scene, SCENE_KEYS, where);
    if (typeof scene.file !== 'string' || !SCENE_FILE.test(scene.file)) refuse(`${where}: file must be a lowercase .html name beside the storyboard.`);
    if (!(scene.seconds >= SCENES.minSeconds && scene.seconds <= SCENES.maxSeconds) || !Number.isInteger(scene.seconds * 2)) {
      refuse(`${where}: seconds must be ${SCENES.minSeconds} to ${SCENES.maxSeconds}, in steps of 0.5.`);
    }
    if (!Number.isInteger(scene.seconds * fps)) refuse(`${where}: ${scene.seconds} seconds is not a whole number of frames at ${fps} fps.`);
    const problem = captionProblem(scene.caption, scene.seconds);
    if (problem) refuse(`${where}: the caption ${problem}.`);
  });
  const seconds = scenes.reduce((sum, scene) => sum + scene.seconds, 0);
  if (seconds > CAPS.maxSeconds) refuse(`The scenes add up to ${seconds} seconds; the limit is ${CAPS.maxSeconds}.`);
  return { title: title.trim(), fps, stillsSource, seconds, scenes: scenes.map((scene) => ({ ...scene })) };
}

/** Reads and checks a storyboard file. `root` is the only folder the scenes may read from. */
export function readStoryboard(path) {
  const file = resolve(path);
  let raw;
  try {
    if (!lstatSync(file).isFile() || lstatSync(file).size > MAX_STORYBOARD_BYTES) refuse(`${file} is not a small regular file.`);
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error instanceof ExplainerRefusal) throw error;
    refuse(`Could not read the storyboard ${file}: ${error.message}`);
  }
  const root = realpathSync(dirname(file));
  const storyboard = parseStoryboard(raw);
  for (const { file: scene } of storyboard.scenes) {
    try {
      if (!lstatSync(join(root, scene)).isFile()) refuse(`${scene} is not a regular file.`);
    } catch (error) {
      if (error instanceof ExplainerRefusal) throw error;
      refuse(`${scene} is not beside the storyboard.`);
    }
  }
  return { root, storyboard };
}

const stamp = (seconds) => {
  const ms = Math.round(seconds * 1000);
  const pad = (value, width) => String(value).padStart(width, '0');
  return `${pad(Math.floor(ms / 3_600_000), 2)}:${pad(Math.floor(ms / 60_000) % 60, 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}`;
};

/** The gap keeps two captions from ever being on screen together, and the last one inside the video. */
const CUE_GAP_SECONDS = 0.1;

/** Pure: one plain cue per scene. */
export function captionCues({ scenes }) {
  let at = 0;
  return scenes.map(({ seconds, caption }) => {
    const cue = { start: at, end: at + seconds - CUE_GAP_SECONDS, text: caption };
    at += seconds;
    return cue;
  });
}

export const toWebVtt = (storyboard) => `WEBVTT\n\n${captionCues(storyboard)
  .map(({ start, end, text }) => `${stamp(start)} --> ${stamp(end)}\n${text}\n`).join('\n')}`;
