// /cynap-activate waits on the COMMIT that was asked for. One loop reads `workspace_status`
// through the local proxy until that commit is live. It previews every handler commit on the way,
// opens the Changes page once, and holds nothing on any server: killed and run again, it picks up
// from what the chain says.
import { stablePortForSlug, probeProxyHealth } from './connect.mjs';
import { changesUrl, cleanText } from './effect-disclosure.mjs';
import { readinessOf } from './activation-readiness.mjs';
import { mcpCall } from './workspace-sync.mjs';
import { openBrowser } from '../bin/operator-proxy.mjs';

/** The wait reads every 5 seconds for ten minutes, then every 15. It has no time limit. */
export const POLL_MS = 5000;
export const SLOW_POLL_MS = 15_000;
export const SLOW_AFTER_MS = 10 * 60 * 1000;
/** A note that goes live by itself does so within seconds; one that is still first after this waits for something else. */
export const NOTE_STILL_MS = 2 * 60 * 1000;
/** Signed out, a real call would reopen the browser sign-in, so one is made only this often. */
export const SIGNED_OUT_RETRY_MS = 15 * 60 * 1000;

const SHA = /^[a-f0-9]{64}$/;
const REASON_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const ENDED = new Set(['stopped', 'expired']);
const IN_FLIGHT = new Set(['approved', 'running']);
/** `workspace_get_commit` on a sha this Org never accepted, or another Org's. */
const NOT_THIS_ORGS_COMMIT = new Set(['commit_unknown', 'commit_orphaned']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const AWAY_SOCKET_CODES = new Set(['ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const AWAY_REASONS = new Set(['proxy_unreachable', 'authorizing', 'operator_authorization_pending', 'gateway_timeout', 'proxy_error']);
const TIMED_OUT_REASONS = new Set(['login_timed_out', 'operator_login_timed_out']);
const AWAY_STATUSES = new Set([429, 502, 503, 504]);
const SIGNED_OUT_REASONS = new Set(['consent_required', 'operator_consent_required', 'reauth_required']);

/**
 * What a failed call says about the proxy: `away` (a restart, a reconnect, a 429, 502, 503 or 504),
 * `login_timed_out`, `signed_out`, or null for an error that is about the request itself. Reads the
 * named reason first: `mcpCall` turns a refused connection and both reconnect 503s into a reason
 * with no socket code and no status.
 */
export function proxyAbsence(error) {
  const reason = error?.reason ?? error?.code;
  if (TIMED_OUT_REASONS.has(reason)) return 'login_timed_out';
  if (SIGNED_OUT_REASONS.has(reason) || error?.status === 401) return 'signed_out';
  if (AWAY_REASONS.has(reason) || AWAY_SOCKET_CODES.has(error?.cause?.code ?? error?.code)) return 'away';
  if (error?.transient === true || error?.name === 'TimeoutError') return 'away';
  return AWAY_STATUSES.has(error?.status) ? 'away' : null;
}

/** The one pause between reads. `reset` starts the ten quick minutes again. */
function createPauses({ wait, now }) {
  let began = now();
  return {
    reset: () => { began = now(); },
    pause: () => wait(now() - began < SLOW_AFTER_MS ? POLL_MS : SLOW_POLL_MS),
  };
}

/** Rides out every absence of the proxy, saying each kind once until the proxy answers again. */
function createPatience({ slug, pauses, now, say, probeHealth }) {
  const told = new Set();
  const session = async () => {
    const health = await probeHealth({ port: stablePortForSlug(slug) });
    return health?.ok === true ? `${health.pid}/${health.credExpiresAt}` : null;
  };
  async function untilSignedIn() {
    const [gone, since] = [await session(), now()];
    for (;;) {
      await pauses.pause();
      const current = await session();
      if ((current !== null && current !== gone) || now() - since >= SIGNED_OUT_RETRY_MS) return;
    }
  }
  /** Waits out an absence; throws the error back when it is anything else. */
  async function absorb(error) {
    const kind = proxyAbsence(error);
    if (kind === null) throw error;
    if (!told.has(kind)) say({ state: 'proxy_absent', kind });
    told.add(kind);
    await (kind === 'signed_out' ? untilSignedIn() : pauses.pause());
  }
  async function call(attempt) {
    for (;;) {
      try {
        const answer = await attempt();
        told.clear();
        return answer;
      } catch (error) {
        await absorb(error);
      }
    }
  }
  return { absorb, call };
}

/** "Was C activated?" is read from the chain: the live ref is C, or C is a recently
 * activated ancestor of it, and C is not the claimed head. Never inferred from timing. */
export function activatedOnChain(status, commitSha) {
  if (status?.head_state?.activating === commitSha) return false;
  if (status?.base_ref?.kind === 'commit' && status.base_ref.value === commitSha) return true;
  return Array.isArray(status?.recent) &&
    status.recent.some((entry) => entry.sha === commitSha && entry.outcome === 'activated');
}

/** The exact Changes link for one commit, or null when the server named no cynap.ai page. */
function changesLink(status, sha) {
  return changesUrl(typeof status?.changes_url === 'string' ? `${status.changes_url}?through=${sha}` : null) ?? null;
}

/** A Request-bound Change receives its activation authority only through its Request's Changes grant. */
async function requestHandoff({ status, range, tool }) {
  for (const sha of range) {
    const view = await tool('workspace_get_commit', { sha, stat_only: true });
    if (view?.ok === false) return view;
    if (view?.ok !== true || !view.commit || !Object.hasOwn(view.commit, 'request_id')) {
      throw new Error('commit Request binding unavailable');
    }
    const requestId = view.commit.request_id;
    if (requestId === null) continue;
    if (typeof requestId !== 'string' || requestId.length === 0) throw new Error('invalid commit Request binding');
    const { request } = await tool('request_get', { id: requestId });
    if (request?.id !== requestId) throw new Error('Request binding unavailable');
    const tip = request.proposal_ref;
    if (!SHA.test(tip ?? '') || !['proposed', 'approved'].includes(request.state)) {
      return { ok: false, code: 'request_not_proposed', commit_sha: sha };
    }
    return { ok: false, code: 'request_owner_consent_required', commit_sha: tip, changes_url: changesLink(status, tip) };
  }
  return null;
}

/**
 * Every handler commit of the batch gets its own preview pass, oldest first. `workspace_status`
 * answers `blocked_by_chain` for a later member, so each one is read by itself. Returns the first
 * refusal or verdict that is not a pass, or null when every member can be approved. `views` receives
 * each member's commit view, which says why only an Owner may approve it.
 */
async function previewRange({ slug, range, tool, patience, previewRunner, onProgress, views }) {
  const passed = new Set();
  for (const sha of range) {
    for (;;) {
      const view = await tool('workspace_get_commit', { sha });
      if (view?.ok === true) {
        views.set(sha, view);
        break;
      }
      const automationId = view?.automation_id;
      if (view?.code !== 'handler_preview_required' || typeof automationId !== 'string') {
        return { code: 'commit_unreadable', ...view, ok: false, commit_sha: sha };
      }
      if (passed.has(`${sha}/${automationId}`)) {
        throw new Error(`preview gate still requires a preview for the same commit ${sha} after a pass; stop and inspect the recorded verdict`);
      }
      let verdict;
      try {
        verdict = await previewRunner({ slug, automationId, commitSha: sha, onStart: onProgress });
      } catch (error) {
        if (error?.refusal && proxyAbsence(error) === null) return { ...error.refusal, ok: false, commit_sha: sha };
        await patience.absorb(error);
        continue;
      }
      onProgress(verdict);
      if (verdict.status !== 'pass') return { ...verdict, ok: false, commit_sha: sha };
      passed.add(`${sha}/${automationId}`);
    }
  }
  return null;
}

/** Which commits of the batch need an Owner and why, and whether every commit's answer could be read. */
function ownerOnlyOf(range, views) {
  const isReasons = (value) => Array.isArray(value) && value.every((reason) => typeof reason === 'string' && REASON_CODE.test(reason));
  const members = range.map((sha) => ({ commit_sha: sha, reasons: views.get(sha)?.owner_only_reasons }));
  return { commits: members.filter(({ reasons }) => isReasons(reasons) && reasons.length > 0),
    checked: members.every(({ reasons }) => isReasons(reasons)) };
}

/** A baseline waits for an Owner in its own review, whoever asks. */
const isBaseline = (view) => view?.commit?.intent === 'baseline';

/**
 * What to print for a batch this seat may see approved, or null when the seat cannot approve it. An Owner's
 * seat answers `step_up_and_activate`. That of an Admin, or of a person given Approve changes, answers `owner_approval_required` with `can_approve`,
 * which a server from before Admin approval leaves out.
 */
function approvalEvent({ status, kind, url, range, views }) {
  if (kind === 'step_up_and_activate') return { state: 'approval_needed', url };
  if (kind !== 'owner_approval_required' || isBaseline(views.get(range[0]))) return null;
  if (status.can_approve === undefined || status.can_approve === false) return null;
  const { commits, checked } = ownerOnlyOf(range, views);
  if (commits.length > 0) return { state: 'owner_needed', url, owner_only: commits };
  if (status.can_approve !== true || !checked) return { state: 'approver_unknown', url };
  return { state: 'approval_needed', url, admin_may_approve: true };
}

/** The refusal for a seat that cannot approve this batch: who can, and why it needs an Owner when it does. */
function seatRefusal({ status, range, views }) {
  if (isBaseline(views.get(range[0]))) return { code: 'owner_seat_required' };
  const { commits } = ownerOnlyOf(range, views);
  if (commits.length > 0) return { code: 'owner_seat_required', owner_only: commits };
  return { code: status.can_approve === false ? 'approver_seat_required' : 'owner_seat_required' };
}

/** A grant that ended before the asked commit went live. The reason is a closed code or left out. */
/** The chain moves before the grant's cursor does, so a commit is still pending only while the chain holds it. */
function endedResult({ commitSha, grant, chain, link }) {
  const remaining = grant.shas.slice(grant.cursor).filter((sha) => chain.includes(sha));
  const first = remaining.length > 0 ? grant.shas.indexOf(remaining[0]) : grant.cursor;
  return { ok: false, code: `activation_${grant.status}`, commit_sha: commitSha, activation_grant_id: grant.id,
    ...(REASON_CODE.test(grant.stopped_reason ?? '') ? { reason: grant.stopped_reason } : {}),
    at_commit: first + 1, total: grant.shas.length, remaining,
    ...(link ? { changes_url: link } : {}) };
}

/**
 * The first commit is a note nobody is working on, and the server says when it goes live. A note keeps its
 * place after the delivery it waited for has ended, so `still` remembers since when the same one has stood first.
 */
function stillNote({ status, first, still, at }) {
  const head = (status.pending ?? []).find((item) => item.commit_sha === first);
  const next = head?.next_action;
  const idle = head?.state === 'pending_activation' && next?.kind === 'auto_activates' && typeof next.message === 'string' &&
    !status.frozen && !status.head_state?.activating && !IN_FLIGHT.has(status.activation_grant?.status);
  if (!idle) return null;
  return still?.sha === first ? still : { sha: first, since: at };
}

const safeKind = (kind) => (REASON_CODE.test(kind ?? '') ? kind : 'unavailable');

/** A read that failed for a reason of its own: its code, a bounded reason, and whether the wait had begun. */
function failedRead({ commitSha, failure, waiting }) {
  const code = [failure?.reason, failure?.code].find((value) => typeof value === 'string' && REASON_CODE.test(value)) ?? 'read_failed';
  const cause = typeof failure?.cause?.code === 'string' ? ` (${failure.cause.code})` : '';
  const message = cleanText(`${failure?.message ?? ''}${cause}`, 200);
  return { ok: false, code, commit_sha: commitSha, read_failed: true, waiting, ...(message ? { failure_message: message } : {}) };
}

/** An ended approval does not stop a commit whose effect has started: the platform finishes it. */
function finishingAt(status, grant) {
  const { activating, phase } = status.head_state ?? {};
  return typeof phase === 'string' && phase !== 'claimed' ? grant.shas.indexOf(activating) : -1;
}

/**
 * Follow `commitSha` until it is live. `say` receives one event per thing worth a line; the
 * answer is `{ ok: true, state: 'activated' }` or a refusal with a `code`.
 */
export async function runActivation(options) {
  const run = { waiting: false };
  try {
    return await follow(options, run);
  } catch (error) {
    if (!run.waiting) throw error;
    return failedRead({ commitSha: options.commitSha, failure: error, waiting: true });
  }
}

async function follow({ slug, commitSha, auto = false, previewRunner, acceptFn, fetchImpl = fetch,
  open = openBrowser, wait = sleep, now = Date.now, probeHealth = probeProxyHealth, say = () => {}, onProgress = () => {} }, run) {
  const proxyUrl = `http://127.0.0.1:${stablePortForSlug(slug)}/mcp`;
  const pauses = createPauses({ wait, now });
  const patience = createPatience({ slug, pauses, now, say, probeHealth });
  const tool = (name, args) => patience.call(() => mcpCall(proxyUrl, name, args, { fetchImpl }));
  let lastLine = null;
  const sayOnce = (event) => {
    const line = JSON.stringify(event);
    if (line !== lastLine) say(event);
    lastLine = line;
  };
  let firstRead = true;
  let keptGrantId = null; // a grant that had already ended when this run started
  let endUnsaid = false; // that grant's end is not printed yet, because its commit is still finishing
  let previewed = false;
  const views = new Map(); // each commit's view, as its preview pass last read it
  let asked = false; // the approval was asked for, or the automatic acceptance went through
  let askedState = null; // what the last request for approval said
  let opened = false; // one browser tab per run
  let grantAtAsk = null; // the newest grant when the approval was asked for
  let kindSaid = null; // the first commit's next action, as last acted on or printed
  let accepted = null;
  let still = null; // the note that stands first and is not moving
  const ask = (event) => {
    if (event.url === null) throw new Error('the server named no Changes page for this Org');
    say(event);
    askedState = event.state;
    // `openBrowser` opens nothing under CYNAP_OPERATOR_NO_BROWSER=1; the link is printed either way.
    if (event.state === 'owner_needed' || opened) return;
    open(event.url, { write: () => {} });
    opened = true;
  };

  let readAgainNow = false;
  for (;;) {
    if (!firstRead && !readAgainNow) {
      run.waiting = true;
      await pauses.pause();
    }
    readAgainNow = false;
    const status = await tool('workspace_status', {});
    if (status?.code === 'plugin_outdated' && !firstRead) {
      // The proxy updates itself and restarts; this process carries on through the new one.
      sayOnce({ state: 'plugin_updating' });
      continue;
    }
    if (status?.ok === false) return run.waiting ? failedRead({ commitSha, failure: status, waiting: true }) : status;
    if (status?.ok !== true) throw new Error('workspace status unavailable');
    const atStart = firstRead;
    firstRead = false;

    const live = () => ({ ok: true, state: 'activated', commit_sha: commitSha, already_live: atStart,
      ready: readinessOf(status, commitSha), channels: status.channels ?? null });
    if (activatedOnChain(status, commitSha)) return live();
    const chain = (status.chain ?? []).map(({ sha }) => sha);
    const at = chain.indexOf(commitSha);
    if (at === -1) {
      const view = await tool('workspace_get_commit', { sha: commitSha, stat_only: true });
      if (view?.state === 'activated') return live();
      // Pending again: the chain moved between the two reads. Outdated: the next status read says so.
      if (view?.state === 'pending' || view?.state === 'activating' || view?.code === 'plugin_outdated') continue;
      if (view?.ok !== true && !NOT_THIS_ORGS_COMMIT.has(view?.code)) return failedRead({ commitSha, failure: view, waiting: run.waiting });
      return { ok: false, code: 'commit_not_on_chain', commit_sha: commitSha };
    }

    still = stillNote({ status, first: chain[0], still, at: now() });

    const newest = status.activation_grant ?? null;
    const shas = newest?.shas ?? (accepted !== null && newest?.id === accepted.activation_grant_id ? accepted.shas : null);
    const grant = newest !== null && Array.isArray(shas) ? { ...newest, shas } : null;
    const covers = grant?.shas.includes(commitSha) === true;
    // The server reads the chain before the grant: a cursor past the asked commit means it went live in between.
    if (covers && grant.shas.indexOf(commitSha) < grant.cursor) continue;
    if (covers && ENDED.has(grant.status)) {
      if (atStart) [keptGrantId, endUnsaid] = [grant.id, true];
      const finishing = finishingAt(status, grant);
      if (finishing !== -1) {
        sayOnce(status.frozen ? { state: 'chain_frozen' }
          : { state: 'finishing', commit: finishing + 1, total: grant.shas.length });
        continue;
      }
      const ended = endedResult({ commitSha, grant, chain, link: changesLink(status, commitSha) });
      if (grant.id !== keptGrantId) return ended;
      if (endUnsaid) say({ state: 'ended_before', ...ended });
      endUnsaid = false;
    }
    if (status.frozen) {
      sayOnce({ state: 'chain_frozen' });
      continue;
    }
    if (grant !== null && IN_FLIGHT.has(grant.status)) {
      sayOnce({ state: 'activating', covers, commit: grant.cursor + 1, total: grant.shas.length });
      continue;
    }
    if (accepted !== null && grant?.id === accepted.activation_grant_id && !covers) {
      const left = chain.slice(0, at + 1).filter((sha) => !grant.shas.includes(sha));
      return endedResult({ commitSha, chain, link: changesLink(status, commitSha), grant: { ...grant, status: 'stopped',
        shas: [...grant.shas, ...left], stopped_reason: grant.stopped_reason ?? accepted.stopped?.reason ?? 'prefix_ended_early' } });
    }
    const settled = grant !== null && !IN_FLIGHT.has(grant.status) && !status.head_state?.activating;
    if (asked && settled && !covers && grant.id !== grantAtAsk && (grant.status === 'completed' || ENDED.has(grant.status))) {
      // An approval for fewer commits is over: the rest needs its own, so its previews and its link come again.
      if (ENDED.has(grant.status)) say({ state: 'ended_before', ...endedResult({ commitSha, grant, chain, link: changesLink(status, commitSha) }) });
      [asked, previewed] = [false, false];
    }

    const range = chain.slice(0, at + 1);
    const preview = () => previewRange({ slug, range, tool, patience, previewRunner, onProgress, views });
    if (!previewed) {
      const refused = await requestHandoff({ status, range, tool }) ?? await preview();
      if (refused) return refused;
      previewed = true;
      pauses.reset();
      readAgainNow = true; // the passes changed what the first commit answers
      continue;
    }

    const head = (status.pending ?? []).find((item) => item.commit_sha === chain[0]);
    const kind = head?.next_action?.kind ?? null;
    const goesAlone = head?.state === 'activating' || kind === 'reconciling' || kind === 'auto_activates';
    const link = changesLink(status, commitSha);
    const approval = approvalEvent({ status, kind, url: link, range, views });
    if (asked) {
      if (goesAlone || kind === null || kind === kindSaid) continue;
      kindSaid = kind;
      if (auto ? kind === 'step_up_and_activate' : approval !== null) {
        if (!auto && approval.state !== askedState) ask(approval);
        continue;
      }
      say({ state: 'next_action_changed', commit_sha: chain[0], kind: safeKind(kind),
        ...(kind === 'owner_approval_required' ? { code: seatRefusal({ status, range, views }).code } : {}) });
      const refused = kind === 'handler_preview_required' ? await preview() : null;
      if (refused) return refused;
      continue;
    }
    if (goesAlone) {
      if (still !== null && now() - still.since >= NOTE_STILL_MS) {
        // A note needs no approval, so there is nothing to approve when the named commit is one itself.
        const isNote = (status.pending ?? []).find((item) => item.commit_sha === commitSha)?.waiting?.stop === 'needs_no_approval';
        return { ok: false, code: 'note_waiting', commit_sha: commitSha, first_commit: chain[0],
          message: cleanText(head.next_action.message, 300), ...(link && !isNote ? { changes_url: link } : {}) };
      }
      sayOnce({ state: 'first_commit_first', commit_sha: chain[0] });
      continue;
    }
    if (auto ? kind !== 'step_up_and_activate' : approval === null) {
      return { ok: false, commit_sha: commitSha, ...(link ? { changes_url: link } : {}),
        ...(kind === 'owner_approval_required' ? seatRefusal({ status, range, views })
          : { code: 'not_activated', next_action: { kind: safeKind(kind) } }) };
    }
    if (auto) {
      let answer;
      try {
        answer = await acceptFn({ slug, commitSha, fetchImpl });
      } catch (error) {
        // The acceptance may have gone through: the next read of the chain tells.
        await patience.absorb(error);
        continue;
      }
      if (answer.ok !== true) return { ...answer, ...(link ? { changes_url: link } : {}) };
      accepted = answer;
    } else {
      ask(approval);
    }
    asked = true;
    grantAtAsk = newest?.id ?? null;
    kindSaid = kind;
    pauses.reset();
  }
}
