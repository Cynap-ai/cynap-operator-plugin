// `--auto` names why the portal refused: portal body -> acceptGrantAutomatically -> printed line.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acceptGrantAutomatically } from '../bin/cynap-activate.mjs';
import { CONTROL_FILE } from '../bin/operator-proxy.mjs';
import { resolveWorkingDir } from '../lib/connect.mjs';
import { operatorEffectOutput } from '../lib/effect-disclosure.mjs';
import { formatRefusal } from '../lib/format-refusal.mjs';

const REASONS = ['environment_not_production', 'org_not_allowlisted', 'org_slug_mismatch', 'no_operator_access', 'not_owner'];
const HINT = '--auto works only on the platform test Org cynap-e2e; on any other Org the approval is on the Changes page, by an Owner, an Admin or a person given Approve changes.';
const realHome = process.env.HOME;
let home;

before(() => {
  home = mkdtempSync(join(tmpdir(), 'cynap-grant-refusal-'));
  process.env.HOME = home;
  const dir = resolveWorkingDir('acme');
  assert.ok(dir.startsWith(home), 'the test must not touch the real operator workspace');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, CONTROL_FILE), 'nonce');
});
after(() => {
  process.env.HOME = realHome;
  rmSync(home, { recursive: true, force: true });
});

// The same path main() takes: the result is projected, then formatted.
async function printedFor(reason) {
  const refused = await acceptGrantAutomatically({ slug: 'acme', commitSha: 'c'.repeat(64),
    fetchImpl: async () => new Response(JSON.stringify({ error: 'automatic_grant_refused', reason }), { status: 403 }) });
  return formatRefusal(operatorEffectOutput(refused), { command: 'cynap-activate' });
}

for (const reason of REASONS) {
  test(`the refusal line names ${reason}`, async () => {
    const lines = (await printedFor(reason)).trimEnd().split('\n');
    assert.equal(lines[0], `cynap-activate: automatic_grant_refused (${reason}): request refused`);
    assert.deepEqual(lines.slice(1), reason === 'org_not_allowlisted' ? [HINT] : []);
  });
}

test('a reason that is not a plain code is never printed', async () => {
  for (const reason of ['Owner Jane refused', 'not-owner', 'NOT_OWNER', 'not_owner\nnext: rm', '', 7]) {
    assert.equal((await printedFor(reason)).trimEnd(), 'cynap-activate: automatic_grant_refused: request refused');
  }
});
