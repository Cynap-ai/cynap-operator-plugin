import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { assessInstallEntry } from '../lib/app-install-readiness.mjs';

const org = 'acme';
const sha = 'a'.repeat(64);
const status = {
  ok: true, org_slug: org, deployment_state: 'deployed', live_digest: sha,
  pending: [], head_state: null, frozen: null, base_ref: { kind: 'digest', value: sha }, recent: [],
  publication: { owed: false, tip: null, tree_commit_sha: null },
};
const facts = { org, workspaceGeneration: 1, selectedCommitSha: null, treeCommitSha: null, appOverlay: false };
const assess = (workspace = status, publication = facts) => assessInstallEntry(org, workspace, publication);

test('manifest refusal precedes publication checks and permits the deployed v2 digest', () => {
  for (const patch of [{ deployment_state: 'empty' }, { deployment_state: 'degraded' }, { live_digest: null }, { live_digest: 'legacy' }]) {
    assert.equal(assess({ ...status, ...patch, publication: null }, null).code, 'no_content_manifest');
  }
  assert.deepEqual(assess(), { ok: true });
});

test('null tree admits an initialized genesis head with no selected commit or prior activation', () => {
  assert.deepEqual(assess(), { ok: true });
  assert.equal(assess(status, { ...facts, workspaceGeneration: null }).code, 'publication_unavailable');
  assert.equal(assess(status, { ...facts, selectedCommitSha: sha }).code, 'publication_unsettled');
  assert.equal(assess({ ...status, base_ref: { kind: 'commit', value: sha } }).code, 'publication_unsettled');
  assert.equal(assess({ ...status, recent: [{ outcome: 'activated' }] }).code, 'publication_unsettled');
  assert.equal(assess({ ...status, publication: { ...status.publication, owed: true } }).code, 'publication_unsettled');
});

test('entry requires successful same-Org reads, a clear chain, and no App overlay', () => {
  assert.equal(assess({ ...status, org_slug: 'other' }).code, 'workspace_status_unavailable');
  assert.equal(assess({ ...status, publication: null }).code, 'publication_unavailable');
  assert.equal(assess({ ...status, pending: [{ commit_sha: sha }] }).code, 'workspace_chain_busy');
  assert.equal(assess({ ...status, frozen: { reason: 'activation_incomplete' } }).code, 'workspace_chain_busy');
  assert.equal(assess(status, null).code, 'publication_unavailable');
  assert.equal(assess(status, { ...facts, org: 'other' }).code, 'publication_unavailable');
  assert.equal(assess(status, { ...facts, appOverlay: true }).code, 'app_overlay_present');
});

test('settled publication requires a non-null tree equal to the tip and publication reader', () => {
  const workspace = { ...status, base_ref: { kind: 'commit', value: sha },
    publication: { owed: false, tip: sha, tree_commit_sha: sha } };
  const publication = { ...facts, selectedCommitSha: sha, treeCommitSha: sha };
  assert.deepEqual(assess(workspace, publication), { ok: true });
  assert.equal(assess({ ...workspace, publication: { ...workspace.publication, tip: 'b'.repeat(64) } }, publication).code, 'publication_unsettled');
  assert.equal(assess(workspace, { ...publication, treeCommitSha: 'b'.repeat(64) }).code, 'publication_unavailable');
});

const pin = { id: 'request-42', number: 42, state_version: 7 };
const requestRead = { request: { ...pin, kind: 'build', title: 'Install Pipeline CRM' } };
const guard = fileURLToPath(new URL('../lib/app-install-readiness.mjs', import.meta.url));

function beforeWrite(t, workspace, read = requestRead) {
  const dir = mkdtempSync(join(tmpdir(), 'app-install-write-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inputs = [workspace, pin, read].map((value, i) => {
    const path = join(dir, `${i}.json`);
    writeFileSync(path, JSON.stringify(value));
    return path;
  });
  const result = spawnSync(process.execPath, [guard, '--before-write', org, ...inputs], { encoding: 'utf8' });
  assert.equal(result.stderr, '');
  return { exit: result.status, report: JSON.parse(result.stdout) };
}

test('the pre-write command stops before apply or push after a Request edit', (t) => {
  assert.deepEqual(beforeWrite(t, status), { exit: 0, report: { ok: true } });
  const edited = { request: { ...requestRead.request, title: 'Use another template', state_version: 8 } };
  assert.deepEqual(beforeWrite(t, status, edited), { exit: 1, report: { ok: false, code: 'request_changed' } });
});

test('the pre-write command checks fresh same-Org manifest state even on the resumed App leg', (t) => {
  const resumed = { ...status, base_ref: { kind: 'commit', value: sha }, publication: { owed: true } };
  assert.deepEqual(beforeWrite(t, resumed), { exit: 0, report: { ok: true } });
  for (const patch of [{ deployment_state: 'degraded' }, { live_digest: 'legacy' }]) {
    assert.deepEqual(beforeWrite(t, { ...resumed, ...patch }), {
      exit: 1, report: { ok: false, code: 'no_content_manifest' },
    });
  }
  assert.deepEqual(beforeWrite(t, { ...resumed, org_slug: 'other' }), {
    exit: 1, report: { ok: false, code: 'workspace_status_unavailable' },
  });
});
