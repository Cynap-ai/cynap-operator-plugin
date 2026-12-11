// The BUNDLED App template CLI (bin/cynap-app-template.mjs), run as an operator runs it: a fresh
// node process over a pulled working directory. Uses the real shipped `pipeline-crm` template.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN = join(__dirname, '..', 'bin', 'cynap-app-template.mjs');
const ORG = 'acme';

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const ORG_FILES = {
  'context/schema.json': json({ version: '2.0', org_slug: ORG, entities: [{ type: 'other_thing', fields: [] }], relationships: [] }),
  'solutions.json': json([{ solution_id: 'other', status: 'active', owned_schemas: ['other_thing'] }]),
  'context/business-map-capabilities.json': json({ version: 1, capabilities: [{ solution_id: 'other', name: 'Other' }] }),
  'portal/config.json': json({ version: '2.0', orgSlug: ORG, generatedAt: 'x', theme: {}, navigation: { items: [] }, pages: [], recordApps: [] }),
};

/** A directory shaped exactly like a fresh /cynap-pull of ORG. */
function pulled(t, { org = ORG, root = mkdtempSync(join(tmpdir(), 'app-template-cli-')) } = {}) {
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {};
  for (const [path, text] of Object.entries(ORG_FILES)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    files[path] = createHash('sha256').update(text).digest('hex');
  }
  mkdirSync(join(root, '.cynap'));
  writeFileSync(join(root, '.cynap', 'state.json'), json({ org, base: 'sha-parent', files }));
  return root;
}

function run(args, { cwd, env = {}, bin = BIN }) {
  const baseEnv = { ...process.env };
  delete baseEnv.CYNAP_OPERATOR_ORG;
  const result = spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...baseEnv, ...env }, encoding: 'utf8' });
  let report = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    report = null;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, report };
}

const snapshot = (dir) => Object.fromEntries(Object.keys(ORG_FILES).map((p) => [p, readFileSync(join(dir, p), 'utf8')]));

test('list prints each template id and name', (t) => {
  const result = run(['list'], { cwd: pulled(t) });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^pipeline-crm\tPipeline CRM$/m);
});

test('apply --dry-run writes nothing and prints operations, never contents', (t) => {
  const dir = pulled(t);
  const before = snapshot(dir);
  const state = readFileSync(join(dir, '.cynap', 'state.json'), 'utf8');
  const { status, report, stdout } = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG, '--dry-run'], { cwd: dir });
  assert.equal(status, 0, stdout);
  assert.deepEqual(report.step, { effect: 'schema', operations: [{ op: 'update', path: 'context/schema.json' }] });
  assert.equal(report.parent, 'sha-parent');
  assert.equal(report.requiredSeat, 'owner-operator');
  assert.match(report.pluginVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(report.remainingSteps, 2);
  assert.ok(!stdout.includes('sales_lead'), 'a dry run printed file contents');
  assert.deepEqual(snapshot(dir), before);
  assert.equal(readFileSync(join(dir, '.cynap', 'state.json'), 'utf8'), state);
});

test('apply writes only the first step and leaves the pull state alone', (t) => {
  const dir = pulled(t);
  const before = snapshot(dir);
  const state = readFileSync(join(dir, '.cynap', 'state.json'), 'utf8');
  const { status, report, stdout } = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG, '--dir', dir], { cwd: tmpdir() });
  assert.equal(status, 0, stdout);
  assert.equal(report.step.effect, 'schema');
  const after = snapshot(dir);
  assert.notEqual(after['context/schema.json'], before['context/schema.json']);
  assert.match(after['context/schema.json'], /"sales_lead"/);
  for (const path of ['solutions.json', 'context/business-map-capabilities.json', 'portal/config.json']) {
    assert.equal(after[path], before[path], `${path} changed in step 1`);
  }
  assert.throws(() => readFileSync(join(dir, 'checks', 'pipeline-crm.check.json')), /ENOENT/);
  assert.equal(readFileSync(join(dir, '.cynap', 'state.json'), 'utf8'), state);
});

test('a working directory that differs from its pull is workdir_dirty', (t) => {
  const dir = pulled(t);
  writeFileSync(join(dir, 'solutions.json'), '[]\n');
  const { status, report } = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG], { cwd: dir });
  assert.equal(status, 1);
  assert.equal(report.code, 'workdir_dirty');
  assert.deepEqual(report.paths, ['solutions.json']);
});

test('a symlinked state file is refused', (t) => {
  const dir = pulled(t);
  const real = join(dir, 'state-elsewhere.json');
  writeFileSync(real, readFileSync(join(dir, '.cynap', 'state.json')));
  rmSync(join(dir, '.cynap', 'state.json'));
  symlinkSync(real, join(dir, '.cynap', 'state.json'));
  const { status, report } = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG, '--dry-run'], { cwd: dir });
  assert.equal(status, 1);
  assert.equal(report.code, 'input_invalid');
  assert.match(report.message, /symlink/);
});

test("another Org's pull is refused", (t) => {
  const dir = pulled(t, { org: 'someone-else' });
  const { status, report } = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG, '--dry-run'], { cwd: dir });
  assert.equal(status, 1);
  assert.equal(report.code, 'input_invalid');
  assert.match(report.message, /someone-else/);
});

test('a --org that disagrees with the session Org is refused', (t) => {
  const dir = pulled(t);
  const viaEnv = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG, '--dry-run'], { cwd: dir, env: { CYNAP_OPERATOR_ORG: 'other' } });
  assert.equal(viaEnv.status, 1);
  assert.equal(viaEnv.report.code, 'input_invalid');

  const home = mkdtempSync(join(tmpdir(), 'app-template-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const inOther = pulled(t, { root: join(home, 'CynapOperator', 'other') });
  mkdirSync(inOther, { recursive: true });
  const viaFolder = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG, '--dry-run'], { cwd: inOther });
  assert.equal(viaFolder.status, 1);
  assert.equal(viaFolder.report.code, 'input_invalid');
  assert.match(viaFolder.report.message, /other/);
});

test('apply requires the pinned id and refuses a different or unreleased template', (t) => {
  const dir = pulled(t);
  const before = snapshot(dir);
  for (const [id, flag, code] of [
    ['pipeline-crm', [], 'template_not_dispatched'],
    ['pipeline-crm', ['--expect', 'other'], 'template_not_dispatched'],
    ['pipeline-crm', ['--expect', 'pipeline-crm', '--expect', 'other'], 'input_invalid'],
    ['no-such-app', ['--expect', 'no-such-app'], 'template_not_released'],
  ]) {
    const { status, report } = run(['apply', id, ...flag, '--org', ORG], { cwd: dir });
    assert.equal(status, 1);
    assert.equal(report.code, code);
  }
  assert.deepEqual(snapshot(dir), before);
});

test('a different Discovery winner cannot replace the template pinned by the person procedure', (t) => {
  const dir = pulled(t);
  const before = snapshot(dir);
  const pinnedId = 'pipeline-crm';
  const discoveryWinner = 'another-app';
  const apply = (id) => run(['apply', id, '--expect', pinnedId, '--org', ORG], { cwd: dir });

  const refused = apply(discoveryWinner);
  assert.equal(refused.status, 1);
  assert.equal(refused.report.code, 'template_not_dispatched');
  assert.deepEqual(snapshot(dir), before);

  const applied = apply(pinnedId);
  assert.equal(applied.status, 0, applied.stdout);
  assert.equal(applied.report.appId, pinnedId);
});

test('apply refuses duplicate merge keys and leaves the pull unchanged', (t) => {
  const dir = pulled(t);
  const plugin = mkdtempSync(join(tmpdir(), 'app-template-fixture-'));
  t.after(() => rmSync(plugin, { recursive: true, force: true }));
  const source = join(__dirname, '..');
  const template = 'skills/install-an-app-template/templates/pipeline-crm';
  for (const path of ['bin/cynap-app-template.mjs', 'lib', '.claude-plugin/plugin.json', template]) {
    mkdirSync(dirname(join(plugin, path)), { recursive: true });
    cpSync(join(source, path), join(plugin, path), { recursive: true });
  }
  const file = 'merge/schema.additions.json';
  const schemaPath = join(plugin, template, file);
  const original = JSON.parse(readFileSync(schemaPath, 'utf8'));
  for (const [field, key] of [
    ['entities', original.entities[0].type],
    ['relationships', JSON.stringify([
      original.relationships[0].source_entity, original.relationships[0].relation_name,
      original.relationships[0].target_entity,
    ])],
  ]) {
    writeFileSync(schemaPath, json({ ...original, [field]: [...original[field], original[field][0]] }));
    const before = snapshot(dir);
    const { status, report } = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG], {
      cwd: dir, bin: realpathSync(join(plugin, 'bin/cynap-app-template.mjs')),
    });
    assert.equal(status, 1);
    assert.equal(report.code, 'duplicate_merge_key');
    assert.deepEqual(report.paths, [file]);
    assert.equal(report.key, key);
    assert.deepEqual(snapshot(dir), before);
  }
});

test('apply checks the App step file size before writing the schema step', (t) => {
  const dir = pulled(t);
  const before = snapshot(dir);
  const path = join(dir, 'solutions.json');
  const oversized = json([{ solution_id: 'other', status: 'active', owned_schemas: ['other_thing'], description: 'x'.repeat(256 * 1024) }]);
  writeFileSync(path, oversized);
  const statePath = join(dir, '.cynap', 'state.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  writeFileSync(statePath, json({ ...state, files: { ...state.files, 'solutions.json': createHash('sha256').update(oversized).digest('hex') } }));
  const { status, report } = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG], { cwd: dir });
  assert.equal(status, 1);
  assert.equal(report.code, 'file_too_large');
  assert.deepEqual(report.paths, ['solutions.json']);
  assert.equal(snapshot(dir)['context/schema.json'], before['context/schema.json']);
});
