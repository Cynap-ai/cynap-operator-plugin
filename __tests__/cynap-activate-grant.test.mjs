// `/cynap-activate --auto`: the proxy asks the portal to accept as the test Org's seeded Owner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acceptGrantAutomatically } from '../bin/cynap-activate.mjs';
import { CONTROL_FILE, requestAutomaticGrant } from '../bin/operator-proxy.mjs';
import { resolveWorkingDir } from '../lib/connect.mjs';
import { proxyAbsence } from '../lib/activation-run-client.mjs';

const SHA = 'c'.repeat(64);

test('requestAutomaticGrant posts the sha with a fresh acceptance id and relays the portal answer', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ activation_grant_id: 'g-1' }), { status: 200 }); };
  const result = await requestAutomaticGrant({ mintHost: 'https://cynap.ai', throughSha: SHA, pluginVersion: '1.0.0',
    getAuthHeaders: () => ({ Authorization: 'Bearer cli' }), fetchImpl, acceptanceRequestId: '22222222-2222-4222-8222-222222222222' });
  assert.equal(seen.url, 'https://cynap.ai/api/auth/operator-cli/activation-grant');
  assert.deepEqual(JSON.parse(seen.init.body), { through_sha: SHA, acceptance_request_id: '22222222-2222-4222-8222-222222222222' });
  assert.deepEqual(result, { status: 200, body: { activation_grant_id: 'g-1' } });
});

test('requestAutomaticGrant needs a credential and a full sha', async () => {
  await assert.rejects(requestAutomaticGrant({ mintHost: 'x', throughSha: 'abc', getAuthHeaders: () => ({}) }), /64-character/);
  await assert.rejects(requestAutomaticGrant({ mintHost: 'x', throughSha: SHA, getAuthHeaders: () => ({}) }), /cynap-connect/);
});

test('acceptGrantAutomatically: an absence is thrown for the wait to ride out, a named refusal is an answer', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cynap-accept-'));
  const before = process.env.HOME;
  process.env.HOME = home;
  try {
    const dir = resolveWorkingDir('cynap-e2e');
    assert.ok(dir.startsWith(home));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, CONTROL_FILE), 'nonce');
    const accept = (status, body) => acceptGrantAutomatically({ slug: 'cynap-e2e', commitSha: SHA,
      fetchImpl: async () => new Response(JSON.stringify(body), { status }) });
    for (const [status, body, kind] of [[502, { error: 'http_502' }, 'away'], [504, null, 'away'], [429, { error: 'rate_limited' }, 'away'],
      [503, { error: 'operator_authorization_pending' }, 'away'], [503, { error: 'operator_login_timed_out' }, 'login_timed_out'],
      [401, { error: 'unauthorized' }, 'signed_out']]) {
      await assert.rejects(accept(status, body), (error) => proxyAbsence(error) === kind, `${status}`);
    }
    assert.deepEqual(await accept(502, { error: 'grant_prefix_unreadable' }), { ok: false, code: 'grant_prefix_unreadable' });
    assert.equal((await accept(409, { error: 'automatic_grant_refused', reason: 'not_owner' })).failureCode, 'not_owner');
  } finally {
    process.env.HOME = before;
    rmSync(home, { recursive: true, force: true });
  }
});
