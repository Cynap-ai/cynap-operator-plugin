// One ffmpeg process turns the frames into the final file. Every scene goes through it in order, so
// there is no separate join, and the mark below is written on the only file there is.

import { spawn } from 'node:child_process';
import { once } from 'node:events';

import { ExplainerRefusal } from './refusal.mjs';
import { VIDEO_ENCODER } from './toolchain.mjs';

/** The platform admits only this exact comment tag. Its owner is the platform; this is a literal copy. */
export const AI_MARK = 'Made with AI';

/** Pure. The thread count is fixed because the encoder's output depends on it. */
export function encodeArgs({ fps, output }) {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', 'pipe:0',
    '-an', '-map_metadata', '-1',
    '-vf', 'scale=in_range=pc:out_range=tv:out_color_matrix=bt709:flags=accurate_rnd+full_chroma_int+bitexact,format=yuv420p',
    '-c:v', VIDEO_ENCODER, '-preset', 'medium', '-crf', '18', '-profile:v', 'high', '-tune', 'animation',
    '-level:v', '4.2', '-refs', '4', '-g', String(fps * 2), '-threads', '4',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
    '-fflags', '+bitexact', '-flags:v', '+bitexact',
    '-metadata', `comment=${AI_MARK}`, '-movflags', '+faststart', '-f', 'mp4', output,
  ];
}

/** Starts the encoder. `write` waits when ffmpeg falls behind, so frames never pile up in memory. */
export function startEncoder({ ffmpeg, fps, output, signal }) {
  const child = spawn(ffmpeg, encodeArgs({ fps, output }), { env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'ignore', 'pipe'], signal, killSignal: 'SIGKILL' });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  const exited = new Promise((done) => {
    child.on('error', (error) => done({ error }));
    child.on('exit', (code) => done({ code }));
  });
  child.stdin.on('error', () => {}); // ffmpeg went away: `exited` carries the reason.
  const failed = ({ code, error }) => new ExplainerRefusal('encode_failed', `ffmpeg could not write the video (${error?.message ?? `exit ${code}`}).`, { details: { stderr: stderr.trim() } });
  return {
    async write(frame) {
      if (child.exitCode !== null || child.signalCode !== null) throw failed(await exited);
      if (child.stdin.write(frame)) return;
      const outcome = await Promise.race([once(child.stdin, 'drain').then(() => null, () => null), exited]);
      if (outcome) throw failed(outcome);
    },
    async finish() {
      child.stdin.end();
      const outcome = await exited;
      if (outcome.code !== 0) throw failed(outcome);
    },
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    },
  };
}
