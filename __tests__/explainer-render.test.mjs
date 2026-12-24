// The explainer renderer: the storyboard rules, the missing-tool message, and real renders in the real
// browser. The real ones need the pinned browser and ffmpeg. Without them they are skipped by name;
// with CYNAP_EXPLAINER_REQUIRED=1 a missing tool fails instead.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { AI_MARK, encodeArgs } from '../explainer/lib/encode.mjs';
import { movesBetween, ORIGIN, resolveRequest } from '../explainer/lib/stage.mjs';
import { captionCues, captionProblem, parseStoryboard, readStoryboard, toWebVtt } from '../explainer/lib/storyboard.mjs';
import { installCommands, PLAYWRIGHT_CORE_VERSION, resolveToolchain } from '../explainer/lib/toolchain.mjs';
import { parseArgs, PARTS, render } from '../explainer/render.mjs';

const EXPLAINER = fileURLToPath(new URL('../explainer/', import.meta.url));
const SAMPLE = join(EXPLAINER, 'sample');
const RENDERER = join(EXPLAINER, 'render.mjs');
const ONE_PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const scene = (over = {}) => ({ file: 'a.html', seconds: 7, caption: 'One plain line.', ...over });
const board = (over = {}) => ({ title: 'A Change', stills_source: 'none', scenes: [scene(), scene(), scene(), scene()], ...over });
const refusedWith = (code, pattern = /./) => (error) => {
  assert.equal(error.code, code, error.stack);
  assert.match(`${error.message} ${JSON.stringify(error.details ?? {})}`, pattern);
  return true;
};

test('the shipped sample is a valid storyboard of 30 to 45 seconds', () => {
  const { storyboard } = readStoryboard(join(SAMPLE, 'storyboard.json'));
  assert.ok(storyboard.seconds >= 30 && storyboard.seconds <= 45);
  assert.equal(storyboard.stillsSource, 'none');
});

test('a storyboard outside the platform limits is refused before anything runs', () => {
  const bad = [
    [board({ extra: 1 }), /unknown keys: extra/],
    [board({ title: '' }), /title/],
    [board({ fps: 61 }), /fps/],
    [board({ stills_source: 'preview' }), /stills_source/],
    [board({ stills_source: undefined }), /stills_source/],
    [board({ scenes: [scene()] }), /4 to 8 scenes/],
    [board({ scenes: Array.from({ length: 9 }, () => scene()) }), /4 to 8 scenes/],
    [board({ scenes: [scene({ file: '../a.html' }), scene(), scene(), scene()] }), /Scene 1: file/],
    [board({ scenes: [scene(), scene({ seconds: 11 }), scene(), scene()] }), /Scene 2: seconds/],
    [board({ fps: 25, scenes: [scene(), scene({ seconds: 7.5 }), scene(), scene()] }), /whole number of frames/],
    [board({ scenes: [scene(), scene(), scene({ caption: 'Tom & Jo' }), scene()] }), /Scene 3: the caption/],
  ];
  for (const [value, pattern] of bad) assert.throws(() => parseStoryboard(value), refusedWith('storyboard_invalid', pattern));
});

test('a caption is one plain line, slow enough to read', () => {
  assert.equal(captionProblem('Quotes get a follow-up.', 7), null);
  for (const text of ['', ' x', 'two\nlines', 'a <b>', 'a & b', 'a --> b', undefined]) assert.ok(captionProblem(text, 7), String(text));
  assert.match(captionProblem('x'.repeat(106), 7), /too fast to read/);
  assert.match(captionProblem('x'.repeat(131), 10), /limit is 130/);
});

test('a caption outside English and Latin letters is refused, with the reason', () => {
  assert.equal(captionProblem('Caf\u00e9 orders over \u20ac50 wait for you.', 7), null);
  for (const text of ['\u05e9\u05dc\u05d5\u05dd', 'Quotes \u05d1\u05d5\u05e7\u05e8', '\u041f\u0440\u0438\u0432\u0435\u0442', 'Done \u{1f389}']) assert.match(captionProblem(text, 7) ?? '', /Write it in English/, text);
});

test('captions follow the scenes, never overlap and end inside the video', () => {
  const parsed = parseStoryboard(board({ scenes: [scene(), scene({ seconds: 8.5 }), scene(), scene()] }));
  const cues = captionCues(parsed);
  cues.forEach((cue, i) => assert.ok(cue.end > cue.start && cue.end < (cues[i + 1]?.start ?? parsed.seconds)));
  const text = toWebVtt(parsed);
  assert.ok(text.startsWith('WEBVTT\n\n00:00:00.000 --> 00:00:06.900\nOne plain line.\n\n00:00:07.000 --> 00:00:15.400\n'));
  assert.doesNotMatch(text, /STYLE|REGION|NOTE|[<&]/);
});

test('a missing tool is named with the exact command that installs it, all at once', async () => {
  const dir = mkdtempSync(join(tmpdir(), "explainer-empty-it's-"));
  try {
    await assert.rejects(resolveToolchain({ env: { CYNAP_EXPLAINER_TOOLCHAIN: dir, PATH: dir }, platform: 'darwin', nodeVersion: '20.1.0' }), (error) => {
      assert.equal(error.code, 'toolchain_missing');
      assert.match(error.message, /Node 22 or newer.*playwright-core.*headless browser.*ffmpeg/);
      assert.ok(error.next.includes(`playwright-core@${PLAYWRIGHT_CORE_VERSION}`), error.next);
      assert.match(error.next, /brew install ffmpeg/);
      return true;
    });
    assert.ok(installCommands(dir, 'darwin').playwright.includes("it'\\''s"), 'a quote in the path stays inside the shell quotes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the encoder writes the mark on the only file, with fixed threads and bit-exact flags', () => {
  const args = encodeArgs({ fps: 30, output: 'out.mp4' }).join(' ');
  assert.ok(args.endsWith(`-metadata comment=${AI_MARK} -movflags +faststart -f mp4 out.mp4`), args);
  for (const flag of ['-an', '-c:v libx264', '-threads 4', '-fflags +bitexact', '-flags:v +bitexact']) assert.ok(args.includes(flag), flag);
});

test('a scene can read its own folder and the template, and nothing else on the disk', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'explainer-roots-')));
  try {
    mkdirSync(join(dir, 'scenes'));
    writeFileSync(join(dir, 'secret.svg'), '<svg/>');
    writeFileSync(join(dir, 'scenes', 'ok.svg'), '<svg/>');
    writeFileSync(join(dir, 'scenes', 'notes.txt'), 'x');
    symlinkSync(join(dir, 'secret.svg'), join(dir, 'scenes', 'link.svg'));
    const roots = { '/scene/': join(dir, 'scenes') };
    assert.equal(resolveRequest(`${ORIGIN}/scene/ok.svg`, roots), join(dir, 'scenes', 'ok.svg'));
    for (const url of [`${ORIGIN}/scene/link.svg`, `${ORIGIN}/scene/..%2fsecret.svg`, `${ORIGIN}/scene//${dir}/secret.svg`, `${ORIGIN}/scene/notes.txt`,
      `${ORIGIN}/scene/`, `${ORIGIN}/other/ok.svg`, `${ORIGIN}/scene/%`, 'https://example.com/scene/ok.svg', 'file:///etc/hosts']) {
      assert.equal(resolveRequest(url, roots), null, url);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a frame is drawn again exactly when something moves', () => {
  assert.equal(movesBetween([[1, 2]], 0.9, 1), false);
  assert.equal(movesBetween([[1, 2]], 0.99, 1.02), true);
  assert.equal(movesBetween([[1, 2]], 1.98, 2.01), true);
  assert.equal(movesBetween([[1, 2]], 2, 2.03), false);
  assert.equal(movesBetween(null, 5, 6), true, 'a scene with its own seek is always drawn');
});

test('the command line is strict', () => {
  assert.deepEqual(parseArgs(['--check']), { check: true, stills: false });
  assert.deepEqual(parseArgs(['--storyboard', 'a', '--out', 'b', '--stills']), { check: false, stills: true, storyboard: 'a', out: 'b' });
  for (const argv of [[], ['--storyboard', 'a'], ['--out', '--stills'], ['--check', '--stills'], ['--nope']]) assert.equal(parseArgs(argv), null);
});

/** What the platform's admission looks at: the box order, and every comment tag. */
function readMp4(bytes) {
  const order = [];
  for (let at = 0; at < bytes.length; at += bytes.readUInt32BE(at)) order.push(bytes.toString('latin1', at + 4, at + 8));
  const text = bytes.toString('latin1');
  return { order, brand: text.slice(8, 12), comments: text.split('\u00a9cmt').length - 1, marks: text.split(AI_MARK).length - 1, audio: text.includes('mp4a') };
}

let toolchain;
let missing;
try {
  toolchain = await resolveToolchain();
} catch (error) {
  if (process.env.CYNAP_EXPLAINER_REQUIRED === '1') throw error;
  missing = error.message;
}

/** Browser or ffmpeg processes this test process still owns. */
const leftovers = () => execFileSync('ps', ['-axo', 'ppid=,command='], { encoding: 'utf8' }).split('\n')
  .filter((line) => line.trim().startsWith(`${process.pid} `) && /headless[-_]shell|ffmpeg/.test(line));

describe('in the real browser', { skip: missing ? `NOT RUN: ${missing}` : false }, () => {
  let dir;
  before(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'explainer-real-')));
    writeFileSync(join(dir, 'secret.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  /** The sample's first four scenes. With `body`, the first one is a plain heading followed by it. */
  const withScene = (name, body, over = {}) => {
    const folder = join(dir, name);
    cpSync(SAMPLE, folder, { recursive: true });
    const sample = JSON.parse(readFileSync(join(SAMPLE, 'storyboard.json'), 'utf8'));
    if (body !== null) {
      const page = readFileSync(join(SAMPLE, '1-what.html'), 'utf8');
      writeFileSync(join(folder, '1-what.html'), page.replace(/<main[\s\S]*<\/main>/, () => `<main class="scene"><div class="head"><h1>Hello</h1></div></main>${body}`));
    }
    writeFileSync(join(folder, 'shot.png'), ONE_PIXEL);
    symlinkSync(join(dir, 'secret.svg'), join(folder, 'link.svg'));
    writeFileSync(join(folder, 'storyboard.json'), JSON.stringify({ ...sample, scenes: sample.scenes.slice(0, 4), ...over }));
    return folder;
  };
  const run = (folder, { stillsOnly = true, signal = new AbortController().signal, out = join(folder, 'out') } = {}) =>
    render({ storyboardPath: join(folder, 'storyboard.json'), out, stillsOnly, signal, toolchain });

  const HOSTILE = {
    'fetch a site': '<script type="module">await fetch("https://example.com")</script>',
    'load a picture by name': '<img src="https://example.com/a.png">',
    'load a picture by address': '<img src="http://1.1.1.1/favicon.ico">',
    'open a socket': '<script type="module">new WebSocket("wss://1.1.1.1")</script>',
    'open WebRTC': '<script type="module">new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:9" }] })</script>',
    'read a file': '<img src="file:///etc/hosts">',
    'read a parent folder': '<img src="/scene/..%2fsecret.svg">',
    'read through a link': '<img src="/scene/link.svg">',
    'frame another page': '<iframe src="https://example.com"></iframe>',
    'start a worker': '<script type="module">new Worker("data:text/javascript,1")</script>',
    'leave the page': '<script type="module">location.href = "https://example.com/?x=1"</script>',
    'open a window': '<script type="module">window.open("https://example.com")</script>',
    'use a timer': '<script type="module">setTimeout(() => {}, 1)</script>',
    'use the clock': '<script type="module">document.title = Date.now()</script>',
    'use chance': '<script type="module">document.title = Math.random()</script>',
    'use an undeclared picture': '<img src="/scene/shot.png">',
    'pack a picture into the page': `<img src="data:image/png;base64,${ONE_PIXEL.toString('base64')}">`,
  };
  for (const [what, body] of Object.entries(HOSTILE)) {
    test(`a scene that tries to ${what} fails the render`, async () => {
      const folder = withScene(what.replaceAll(' ', '-'), body);
      await assert.rejects(run(folder), refusedWith('scene_refused', /Scene 1 \(1-what\.html\)/));
      assert.deepEqual(readdirSync(join(folder, 'out')), [], 'nothing is left behind');
    });
  }

  test('a declared Fixture render picture is allowed', async () => {
    const folder = withScene('declared-still', '<img src="/scene/shot.png" alt="">', { stills_source: 'fixture_render' });
    assert.equal((await run(folder)).ok, true);
  });

  test('layout problems are named, and stop a full render', async () => {
    const at = (style, text) => `<p style="position:absolute;${style}">${text}</p>`;
    const folder = withScene('layout', [
      at('left:1800px;top:500px;white-space:nowrap', 'Runs off the frame'), at('left:200px;top:950px', 'Under the captions'),
      at('left:200px;top:400px;font-size:20px', 'Tiny'), at('left:200px;top:500px;color:#ccc', 'Faint'),
      at('left:200px;top:600px', 'One on top'), at('left:210px;top:605px', 'Of the other'),
      at('left:200px;top:700px;width:60px;overflow:hidden;white-space:nowrap', 'Cut off here'), at('left:900px;top:400px', '\u05e9\u05dc\u05d5\u05dd'),
      at('left:900px;top:500px;animation:rise 1s 6s both', 'Too late'), at('left:900px;top:600px;width:900px', 'word '.repeat(30)),
    ].join(''));
    const { ok, scenes, stills } = await run(folder);
    assert.equal(ok, false);
    assert.equal(stills.length, 4);
    assert.deepEqual([...new Set(scenes[0].findings.map(({ code }) => code))].sort(), ['arrives_too_late', 'letters_not_in_fonts', 'low_contrast',
      'text_cut_off', 'text_off_frame', 'text_overlaps', 'text_too_small', 'text_under_captions', 'too_much_to_read']);
    assert.ok(scenes.slice(1).every(({ findings }) => findings.length === 0), 'the sample scenes stay clean');
    await assert.rejects(run(folder, { stillsOnly: false, out: join(folder, 'full') }), refusedWith('scenes_need_fixing', /text_overlaps/));
    assert.deepEqual(readdirSync(join(folder, 'full')), []);
  });

  test('text that leaves before the end is checked and pictured just before it goes', async () => {
    const leaving = (style, text) => `<p data-out style="position:absolute;white-space:nowrap;--until:4;${style}">${text}</p>`;
    const folder = withScene('leaving', leaving('left:200px;top:500px', '\u05e9\u05dc\u05d5\u05dd') + leaving('left:1700px;top:600px', 'A line that runs off the frame'));
    const { ok, scenes, stills } = await run(folder);
    assert.equal(ok, false);
    assert.deepEqual(scenes[0].findings.map(({ code, atSecond }) => [code, atSecond]).sort(), [['letters_not_in_fonts', 4], ['text_cut_off', 4], ['text_off_frame', 4]]);
    assert.deepEqual(stills.map((path) => path.split('/').at(-1)).slice(0, 2), ['scene-1.png', 'scene-1-leaving-1.png']);
    const [settled, before] = ['scene-1.png', 'scene-1-leaving-1.png'].map((name) => readFileSync(join(folder, 'out', name)));
    assert.ok(!settled.equals(before), 'the second picture shows what the first no longer does');
  });

  test('the shipped sample passes, with a picture of the piece that leaves', async () => {
    const { ok, stills } = await run(withScene('sample', null));
    assert.equal(ok, true);
    assert.equal(stills.filter((path) => path.includes('-leaving-')).length, 1);
  });

  test('a refused render removes the video of the one before it, and nothing else', async () => {
    const folder = withScene('refused-again', '<p style="position:absolute;left:1800px;top:500px;white-space:nowrap">Runs off the frame</p>');
    mkdirSync(join(folder, 'out'));
    for (const name of [...Object.values(PARTS).map(({ file }) => file), 'notes.txt']) writeFileSync(join(folder, 'out', name), 'old');
    await assert.rejects(run(folder, { stillsOnly: false }), refusedWith('scenes_need_fixing'));
    assert.deepEqual(readdirSync(join(folder, 'out')), ['notes.txt']);
  });

  test('an endless loop is stopped, and neither a browser nor a file stays behind', { timeout: 60_000 }, async () => {
    const folder = withScene('loop', '<script type="module">for (;;) {}</script>');
    await assert.rejects(run(folder, { signal: AbortSignal.timeout(4000) }));
    assert.deepEqual(readdirSync(join(folder, 'out')), []);
    assert.deepEqual(leftovers(), []);
  });

  test('two renders are byte-identical and carry what the platform admits', { timeout: 300_000 }, async () => {
    const folder = withScene('twice', null, { fps: 24 });
    const results = [];
    for (const out of ['one', 'two']) results.push(await run(folder, { stillsOnly: false, out: join(folder, out) }));
    for (const { file } of Object.values(PARTS)) {
      assert.ok(readFileSync(join(folder, 'one', file)).equals(readFileSync(join(folder, 'two', file))), `${file} differs between two renders`);
    }
    assert.deepEqual(readdirSync(join(folder, 'one')).sort(), ['captions.vtt', 'poster.png', 'video.mp4']);
    const video = readFileSync(join(folder, 'one', 'video.mp4'));
    const mp4 = readMp4(video);
    assert.equal(mp4.brand, 'isom');
    assert.ok(mp4.order.indexOf('moov') > 0 && mp4.order.indexOf('moov') < mp4.order.indexOf('mdat'), 'faststart');
    assert.deepEqual([mp4.comments, mp4.marks, mp4.audio], [1, 1, false]);
    const poster = readFileSync(join(folder, 'one', 'poster.png'));
    assert.deepEqual([poster.readUInt32BE(16), poster.readUInt32BE(20)], [1920, 1080]);
    const [{ frames, seconds, fps, parts }] = results;
    assert.equal(frames, seconds * fps);
    assert.equal(parts.video.sizeBytes, video.length);
    assert.deepEqual(leftovers(), []);
  });

  test('a stopped command cleans up and says so', { timeout: 60_000 }, async () => {
    const folder = withScene('stopped', null);
    const child = spawn(process.execPath, [RENDERER, '--storyboard', join(folder, 'storyboard.json'), '--out', join(folder, 'out')], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { if (String(chunk).includes('rendered scene 1')) child.kill('SIGTERM'); });
    const code = await new Promise((done) => { child.on('exit', done); });
    assert.equal(code, 143);
    assert.equal(JSON.parse(stdout.trim().split('\n').at(-1)).code, 'stopped');
    assert.deepEqual(readdirSync(join(folder, 'out')), []);
  });
});
