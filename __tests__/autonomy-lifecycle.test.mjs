import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { projectTree } from '../scripts/mirror-projection.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(root, path), 'utf8');

test('platform-invariants carries the canonical automatic-until-activation rule', () => {
  const doc = read('skills/platform-invariants/SKILL.md');
  assert.match(doc, /^## Lifecycle: automatic until activation$/m);
  assert.match(doc, /never ask the human in chat/);
  assert.match(doc, /Owner's approval on the Changes page\n\(one click\) is the approval/);
});

test('workspace guard deny reason names the operator route and does not tell the agent to ask a human', () => {
  const src = read('lib/workspace-guard.mjs');
  const reason = src.slice(src.indexOf('const DENY_REASON'), src.indexOf("';", src.indexOf('const DENY_REASON')));
  assert.doesNotMatch(reason, /ask a human/i);
  assert.match(reason, /cynap-push/);
  assert.match(reason, /\/cynap-activate/);
});

test('push and activate docs treat push as a draft and the Changes approval as the approval', () => {
  const push = read('commands/cynap-push.md');
  assert.match(push, /A push is a draft/);
  assert.doesNotMatch(push, /ask (the human|the owner|for approval)|needs? (chat )?approval/i);
  assert.match(read('commands/cynap-activate.md'), /do not ask in chat first/);
});

// An approval is one click. The scan set is the tree the public mirror ships; generated modules carry route
// and type names, not wording. The only code left is the one a vendor's own login page asks for.
test('no shipped text says an activation needs a code', () => {
  const banned = /authenticator\b|step[\s-]+up|\bTOTP\b/i;
  const vendorLogin = 'skills/author-a-code-execution/SKILL.md';
  const dest = mkdtempSync(join(tmpdir(), 'cynap-shipped-words-'));
  try {
    projectTree({ destDir: dest, sourceSha: 'shipped-words' });
    const files = readdirSync(dest, { recursive: true, encoding: 'utf8' }).filter((path) => /\.(md|mjs|sh|json|tsx?)$/.test(path)
      && !path.startsWith('__tests__/') && !path.endsWith('.generated.mjs') && path !== 'lib/cynap-sdk-types.mjs');
    for (const path of ['commands/cynap-activate.md', 'lib/format-refusal.mjs', 'bin/cynap-activate.mjs', vendorLogin]) {
      assert.ok(files.includes(path), `the scan misses ${path}`);
    }
    const hits = files.filter((path) => banned.test(readFileSync(join(dest, path), 'utf8')));
    assert.deepEqual(hits, [vendorLogin]);
    const vendorHits = readFileSync(join(dest, vendorLogin), 'utf8').match(new RegExp(banned.source, 'gi'));
    assert.deepEqual(vendorHits, ['TOTP']);
  } finally {
    rmSync(dest, { recursive: true, force: true });
  }
});
