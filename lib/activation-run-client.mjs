// The CLI side of an Owner's activation: open one operator activation request through the
// local proxy, read its status with short GETs until the Owner approves on Changes, then follow the
// grant. No request is held open across the approval wait, so a dropped loopback connection costs
// one retry, never the activation.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveWorkingDir, stablePortForSlug } from './connect.mjs';
import { unwrapToolEnvelope } from './format-refusal.mjs';
import { CONTROL_FILE, CONTROL_HEADER, OWNER_ACTIVATION_PATH } from '../bin/operator-proxy.mjs';

/** Connection-class failures a restarting or briefly busy proxy produces. Anything else is real. */
export const CONNECTION_RETRY_CODES = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'ECONNREFUSED']);
export const CONNECTION_RETRIES = 3;
export const CONNECTION_RETRY_WINDOW_MS = 10_000;
/** How often the CLI reads its activation request, and how long: the request's own 15-minute life
 * (§3.2 step 5: 12 reads a minute, under the status route's 15-a-minute limiter). */
export const REQUEST_POLL_MS = 5000;
export const REQUEST_WAIT_MS = 15 * 60 * 1000;
/** With no approval after this long, the CLI says once how to enrol an authenticator (§3.5). */
export const FACTOR_HINT_AFTER_MS = 2 * 60 * 1000;
/** How often the CLI reads an accepted grant, and the slack past its `run_deadline`. */
export const GRANT_POLL_MS = 5000;
export const GRANT_DEADLINE_SLACK_MS = 60 * 1000;
const GRANT_FALLBACK_WAIT_MS = 35 * 60 * 1000;

export const GRANT_TERMINAL = new Set(['completed', 'stopped', 'expired']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The proxy stayed unreachable through every retry. `causeCode` is the last socket error. */
export class ProxyUnreachableError extends Error {
  constructor(causeCode, requestId = null) {
    super(requestId
      ? `the operator proxy stopped answering (${causeCode}); the approval page still works on Changes. Run /cynap-status, then re-run /cynap-activate.`
      : `the operator proxy is not reachable (${causeCode}); it restarts after a plugin update. Run /cynap-status, then re-run /cynap-activate.`);
    this.name = 'ProxyUnreachableError';
    this.code = 'proxy_unreachable';
    this.causeCode = causeCode;
    this.requestId = requestId;
  }
}

export function connectionCode(error) {
  const code = error?.cause?.code ?? error?.code;
  return typeof code === 'string' && CONNECTION_RETRY_CODES.has(code) ? code : null;
}

/** One proxy call. A connection-class error is retried at most three times within ten seconds. */
export async function callProxy(call, { wait = sleep, now = Date.now, requestId = null } = {}) {
  const started = now();
  for (let retries = 0; ; retries += 1) {
    try {
      return await call();
    } catch (error) {
      const code = connectionCode(error);
      if (!code) throw error;
      const delay = 500 * 2 ** retries;
      if (retries >= CONNECTION_RETRIES || now() - started + delay > CONNECTION_RETRY_WINDOW_MS) {
        throw new ProxyUnreachableError(code, requestId);
      }
      await wait(delay);
    }
  }
}

function readNonce(slug) {
  const nonce = readFileSync(join(resolveWorkingDir(slug), CONTROL_FILE), 'utf8').trim();
  if (!nonce) throw new Error('operator activation: local control nonce is missing; run /cynap-connect again.');
  return nonce;
}

const proxyBase = (slug) => `http://127.0.0.1:${stablePortForSlug(slug)}`;

/**
 * §3.2 step 1: open the Owner's activation request through `throughSha`. The proxy opens the
 * approval page in the browser. Answers `{ ok: true, request_id, url, expires_at }` or a refusal
 * (`owner_seat_required` carries the plain `changes_url`).
 */
export async function openOwnerActivation({ slug, throughSha, fetchImpl = fetch, wait = sleep, now = Date.now }) {
  const response = await callProxy(() => fetchImpl(`${proxyBase(slug)}${OWNER_ACTIVATION_PATH}`, {
    method: 'POST',
    headers: { [CONTROL_HEADER]: readNonce(slug), 'Content-Type': 'application/json' },
    body: JSON.stringify({ through_sha: throughSha }),
  }), { wait, now });
  const body = await response.json().catch(() => null);
  if (response.ok && typeof body?.request_id === 'string' && typeof body?.url === 'string') {
    return { ok: true, request_id: body.request_id, url: body.url, expires_at: body.expires_at ?? null };
  }
  return { ok: false, code: typeof body?.error === 'string' ? body.error : `http_${response.status}`,
    ...(typeof body?.changes_url === 'string' ? { changes_url: body.changes_url } : {}) };
}

/**
 * §3.2 step 5: read the request every 5 s for up to 15 minutes. Answers `{ ok: true,
 * activation_grant_id }` once the Owner approved, else a refusal: a request that expired or was
 * replaced is `operator_request_expired`, a credential the portal no longer admits is
 * `operator_request_revoked`. `onSlow` fires once if no approval came within two minutes.
 */
export async function followOwnerActivation({
  slug, requestId, fetchImpl = fetch, wait = sleep, now = Date.now, pollMs = REQUEST_POLL_MS,
  waitMs = REQUEST_WAIT_MS, hintAfterMs = FACTOR_HINT_AFTER_MS, onSlow = () => {},
}) {
  const headers = { [CONTROL_HEADER]: readNonce(slug) };
  const began = now();
  let hinted = false;
  for (;;) {
    const response = await callProxy(
      () => fetchImpl(`${proxyBase(slug)}${OWNER_ACTIVATION_PATH}/${requestId}`, { headers }), { wait, now, requestId });
    const body = await response.json().catch(() => null);
    if (response.status === 401) return { ok: false, code: 'operator_request_revoked', request_id: requestId };
    if (response.ok) {
      if (body?.status === 'consumed' && typeof body.activation_grant_id === 'string') {
        return { ok: true, activation_grant_id: body.activation_grant_id };
      }
      if (body?.status === 'expired' || body?.status === 'superseded') {
        return { ok: false, code: 'operator_request_expired', request_id: requestId };
      }
    } else if (response.status !== 429 && response.status < 500) {
      // Only a 4xx other than 429 is final; 429 and 5xx (a proxy or portal blip) keep the wait going.
      return { ok: false, code: typeof body?.error === 'string' ? body.error : `http_${response.status}`, request_id: requestId };
    }
    const waited = now() - began;
    if (!hinted && waited >= hintAfterMs) {
      hinted = true;
      onSlow();
    }
    if (waited + pollMs >= waitMs) return { ok: false, code: 'operator_request_expired', request_id: requestId };
    await wait(pollMs);
  }
}

/** One `workspace_status` read for an exact grant id through the local proxy. */
async function readGrant({ slug, activationGrantId, fetchImpl, wait, now }) {
  const response = await callProxy(() => fetchImpl(`${proxyBase(slug)}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'workspace_status', arguments: { activation_grant_id: activationGrantId } } }),
  }), { wait, now });
  const status = unwrapToolEnvelope(await response.json().catch(() => null));
  const grant = status?.activation_grant;
  return grant && grant.id === activationGrantId ? grant : null;
}

/**
 * Follow an accepted grant until `completed`, `stopped` or `expired`. The wait cap is the server's
 * `run_deadline` plus slack; a grant still running past it is reported as such, never guessed.
 */
export async function followGrant({
  slug, activationGrantId, fetchImpl = fetch, wait = sleep, now = Date.now, pollMs = GRANT_POLL_MS,
  onStep = () => {},
}) {
  const began = now();
  let lastStep = null;
  for (;;) {
    const grant = await readGrant({ slug, activationGrantId, fetchImpl, wait, now });
    const step = grant ? `${grant.cursor}/${grant.status}` : null;
    if (step && step !== lastStep) {
      lastStep = step;
      onStep(grant);
    }
    if (grant && GRANT_TERMINAL.has(grant.status)) return grant;
    const deadline = Date.parse(grant?.run_deadline ?? '');
    const cap = Number.isFinite(deadline) ? deadline + GRANT_DEADLINE_SLACK_MS : began + GRANT_FALLBACK_WAIT_MS;
    if (now() + pollMs > cap) return { ...(grant ?? { id: activationGrantId }), status: grant?.status ?? 'unknown', waited_out: true };
    await wait(pollMs);
  }
}

/**
 * The `--json` shape for a chain: `{state, through, members:[{sha, position, outcome}],
 * stopped?:{at_position, reason, remaining:[sha]}}`. Positions before the cursor activated; the
 * cursor's member is where a stopped grant stopped; the rest never ran.
 */
export function chainReport({ through, members, grant, state }) {
  const shas = Array.isArray(members) ? members : [];
  const cursor = Number.isInteger(grant?.cursor) ? grant.cursor : 0;
  const ended = grant && (grant.status === 'stopped' || grant.status === 'expired');
  const report = {
    state,
    through,
    members: shas.map((sha, position) => ({
      sha,
      position,
      outcome: position < cursor ? 'activated' : ended && position === cursor ? grant.status : 'pending',
    })),
  };
  if (ended && cursor < shas.length) {
    report.stopped = { at_position: cursor, reason: grant.stopped_reason ?? grant.status, remaining: shas.slice(cursor) };
  }
  return report;
}
