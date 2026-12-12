// Offline check for the person procedure. Workspace status and publication facts are server reads.
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { WORKSPACE_REFUSAL_DOCS } from './surface-contract.generated.mjs';

const SHA = /^[a-f0-9]{64}$/;
const stop = (code) => {
  if (!Object.hasOwn(WORKSPACE_REFUSAL_DOCS, code)) throw new Error('Unknown install refusal');
  return { ok: false, code };
};

function checkManifest(org, status) {
  if (!org || status?.ok !== true || status.org_slug !== org) return stop('workspace_status_unavailable');
  // Remove this check when first activation can safely bootstrap a v2 manifest.
  if (status.deployment_state !== 'deployed' || typeof status.live_digest !== 'string' || !SHA.test(status.live_digest)) {
    return stop('no_content_manifest');
  }
  return { ok: true };
}

function checkBeforeWrite(org, status, pinned, read) {
  const manifest = checkManifest(org, status);
  if (!manifest.ok) return manifest;
  const request = read?.request;
  if (typeof pinned?.id !== 'string' || !pinned.id || !Number.isSafeInteger(pinned.number) ||
      pinned.number < 1 || !Number.isSafeInteger(pinned.state_version) || pinned.state_version < 0 ||
      read?.ok === false || request?.id !== pinned.id || request.number !== pinned.number ||
      request.state_version !== pinned.state_version || request.kind !== 'build') {
    return stop('request_changed');
  }
  return { ok: true };
}

export function assessInstallEntry(org, status, facts) {
  const manifest = checkManifest(org, status);
  if (!manifest.ok) return manifest;
  if (!Array.isArray(status.pending) || status.pending.length !== 0 || status.frozen !== null || status.head_state !== null) {
    return stop('workspace_chain_busy');
  }

  const publication = status.publication;
  if (!publication || facts?.org !== org || !Number.isSafeInteger(facts.workspaceGeneration) ||
      facts.workspaceGeneration < 1 ||
      (facts.selectedCommitSha !== null &&
        (typeof facts.selectedCommitSha !== 'string' || !SHA.test(facts.selectedCommitSha))) ||
      typeof facts.appOverlay !== 'boolean' || facts.treeCommitSha !== publication.tree_commit_sha) {
    return stop('publication_unavailable');
  }
  if (facts.appOverlay) return stop('app_overlay_present');
  if (publication.owed !== false) return stop('publication_unsettled');

  const { tree_commit_sha: tree, tip } = publication;
  const first = tree === null && tip === null && facts.selectedCommitSha === null && status.base_ref?.kind === 'digest' &&
    Array.isArray(status.recent) && status.recent.every((entry) => entry.outcome === 'orphaned');
  const settled = typeof tree === 'string' && SHA.test(tree) && tree === tip &&
    status.base_ref?.kind === 'commit' && status.base_ref.value === tip;
  return first || settled ? { ok: true } : stop('publication_unsettled');
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const beforeWrite = args[0] === '--before-write';
  const [org, statusPath, evidencePath, requestPath] = beforeWrite ? args.slice(1) : args;
  let result;
  try {
    const status = readJson(statusPath);
    result = beforeWrite
      ? checkBeforeWrite(org, status, readJson(evidencePath), readJson(requestPath))
      : assessInstallEntry(org, status, evidencePath ? readJson(evidencePath) : null);
  } catch {
    result = stop('input_invalid');
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) process.exitCode = 1;
}
