// Rides out a dropped read. A pull makes hundreds of reads and writes nothing until the last one
// arrives, so without this one lost connection ends the whole pull.
import { IDEMPOTENT_TOOL_NAMES } from '../bin/operator-proxy.mjs';
import { proxyAbsence } from './activation-run-client.mjs';

/** The wait before each further attempt: four attempts in all. */
export const READ_RETRY_DELAYS_MS = [500, 1500, 4000];
/** No further attempt starts once a read has taken this long. */
export const MAX_READ_RETRY_MS = 30_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `attempt`, and again while it fails as an absence (429, 502, 503, 504 or a dropped
 * connection). Only a tool on the proxy's read-only list is ever run twice: any other tool gets
 * one attempt. When the attempts run out, the first error is thrown.
 */
export async function retryRead(tool, attempt, { onRetry = () => {}, wait = sleep, now = Date.now } = {}) {
  const delays = IDEMPOTENT_TOOL_NAMES.has(tool) ? READ_RETRY_DELAYS_MS : [];
  const began = now();
  let first = null;
  for (let tries = 0; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (proxyAbsence(error) !== 'away') throw error;
      first ??= error;
      if (tries >= delays.length || now() - began + delays[tries] > MAX_READ_RETRY_MS) throw first;
      onRetry(`${tool} got no answer; trying again in ${delays[tries] / 1000}s…`);
      await wait(delays[tries]);
    }
  }
}
