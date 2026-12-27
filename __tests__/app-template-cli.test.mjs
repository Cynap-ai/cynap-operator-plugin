// The BUNDLED App template CLI (bin/cynap-app-template.mjs), run as an operator runs it: a fresh
// node process over a pulled working directory. Uses the real shipped `pipeline-crm` template.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTemplates } from '../bin/cynap-app-template.mjs';
import { evaluateChecks } from '../bin/cynap-checks-core.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN = join(__dirname, '..', 'bin', 'cynap-app-template.mjs');
const ORG = 'acme';
const TEMP_SUITE = 'checks/pipeline-crm-schema-install.check.json';
const SCHEMA_SHA = 'a'.repeat(64);

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const ORG_FILES = {
  'context/schema.json': json({ version: '2.0', org_slug: ORG, entities: [{ type: 'other_thing', fields: [] }], relationships: [] }),
  'solutions.json': json([{ solution_id: 'other', status: 'active', owned_schemas: ['other_thing'] }]),
  'context/business-map-capabilities.json': json({ version: 1, capabilities: [{ solution_id: 'other', name: 'Other' }] }),
  'portal/config.json': json({ version: '2.0', orgSlug: ORG, generatedAt: 'x', theme: {}, navigation: { items: [] }, pages: [], recordApps: [] }),
};

/** A directory shaped exactly like a fresh /cynap-pull of ORG. */
function pulled(t, { org = ORG, root = mkdtempSync(join(tmpdir(), 'app-template-cli-')), tree = ORG_FILES, base = 'sha-parent' } = {}) {
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {};
  for (const [path, text] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    files[path] = createHash('sha256').update(text).digest('hex');
  }
  mkdirSync(join(root, '.cynap'));
  writeFileSync(join(root, '.cynap', 'state.json'), json({ org, base, files }));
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

const stepPaths = ({ effect, operations }) => ({ effect, operations: operations.map(({ op, path }) => ({ op, path })) });

const snapshot = (dir) => Object.fromEntries(Object.keys(ORG_FILES).map((p) => [p, readFileSync(join(dir, p), 'utf8')]));

test('list prints each template id and name', (t) => {
  const result = run(['list'], { cwd: pulled(t) });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^pipeline-crm\tPipeline CRM$/m);
  assert.match(result.stdout, /^bookkeeper\tBookkeeper$/m);
  assert.match(result.stdout, /^secretary\tSecretary$/m);
});

test('apply --dry-run writes nothing and prints operations, never contents', (t) => {
  const dir = pulled(t);
  const before = snapshot(dir);
  const state = readFileSync(join(dir, '.cynap', 'state.json'), 'utf8');
  const { status, report, stdout } = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG, '--dry-run'], { cwd: dir });
  assert.equal(status, 0, stdout);
  assert.deepEqual(stepPaths(report.step), { effect: 'schema', operations: [
    { op: 'update', path: 'context/schema.json' },
  ] });
  assert.equal(report.parent, 'sha-parent');
  assert.equal(report.requiredSeat, 'operator');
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

test('apply plans a relationship repair at the 1,000-file limit', (t) => {
  const template = readTemplates().get('pipeline-crm');
  const merge = (file) => JSON.parse(Buffer.from(template.get(`merge/${file}.json`)).toString('utf8'));
  const suitePath = 'checks/pipeline-crm.check.json';
  const { description: _description, assertions, ...suite } = JSON.parse(Buffer.from(template.get(`files/${suitePath}`)).toString('utf8'));
  const tree = {
    'context/schema.json': json({
      version: '2.0', org_slug: ORG, entities: merge('schema.additions').entities, relationships: [],
    }),
    'solutions.json': json([merge('solutions.entry')]),
    'context/business-map-capabilities.json': json({
      version: 1, capabilities: [merge('business-map-capability.entry')],
    }),
    'portal/config.json': json({ ...JSON.parse(ORG_FILES['portal/config.json']), recordApps: [merge('portal-record-app')] }),
    [suitePath]: json({ ...suite, assertions: assertions.filter(({ file }) => file !== 'context/business-map-capabilities.json') }),
    ...Object.fromEntries(Array.from({ length: 995 }, (_, index) => [`context/notes/${index}.md`, 'fixture\n'])),
  };
  assert.equal(Object.keys(tree).length, 1000);
  const dir = pulled(t, { tree });
  const { status, report, stdout } = run(
    ['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG, '--dry-run'], { cwd: dir },
  );
  assert.equal(status, 0, stdout);
  assert.equal(report.remainingSteps, 1);
  assert.deepEqual(stepPaths(report.step), { effect: 'schema', operations: [{ op: 'update', path: 'context/schema.json' }] });
});

test('apply refuses a final suite with the old capability assertion', (t) => {
  const suitePath = 'checks/pipeline-crm.check.json';
  const template = readTemplates().get('pipeline-crm');
  const cwd = pulled(t, { tree: { ...ORG_FILES, [suitePath]: Buffer.from(template.get(`files/${suitePath}`)).toString('utf8') } });
  const { status, report } = run(
    ['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG, '--dry-run'], { cwd },
  );
  assert.notEqual(status, 0);
  assert.equal(report.code, 'merge_conflict');
  assert.deepEqual(report.paths, [suitePath]);
});

test('apply reuses a matching entity and preserves unrelated business records', (t) => {
  const additions = JSON.parse(Buffer.from(readTemplates().get('pipeline-crm').get('merge/schema.additions.json')));
  const schema = JSON.parse(ORG_FILES['context/schema.json']);
  const existing = additions.entities[0];
  const dir = pulled(t, { tree: {
    ...ORG_FILES, 'context/schema.json': json({ ...schema, entities: [...schema.entities, existing] }),
  } });
  const { status, report, stdout } = run(['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG], { cwd: dir });
  assert.equal(status, 0, stdout);
  assert.equal(report.step.effect, 'schema');
  const { entities } = JSON.parse(readFileSync(join(dir, 'context/schema.json')));
  assert.deepEqual(entities.filter(({ type }) => type === existing.type), [existing]);
  assert.deepEqual(entities.filter(({ type }) => type === 'other_thing'), schema.entities);
  assert.ok(entities.some(({ type }) => type === additions.entities[1].type));
});

test('apply hands off merge and ownership conflicts before writing, including on repeat', (t) => {
  const template = readTemplates().get('pipeline-crm');
  const { entities: [entity] } = JSON.parse(Buffer.from(template.get('merge/schema.additions.json')));
  const schema = JSON.parse(ORG_FILES['context/schema.json']);
  const [owner] = JSON.parse(ORG_FILES['solutions.json']);
  const priorValue = 'custom field kept by the business';
  const cases = [
    { code: 'merge_conflict', paths: ['context/schema.json'], key: entity.type,
      overrides: { 'context/schema.json': json({ ...schema,
        entities: [...schema.entities, { ...entity, description: priorValue }] }) } },
    { code: 'ownership_conflict', paths: ['solutions.json'], key: entity.type,
      overrides: { 'solutions.json': json([{ ...owner, owned_schemas: [...owner.owned_schemas, entity.type] }]),
        'context/schema.json': json({ ...schema, entities: [...schema.entities, entity] }) } },
    { code: 'ownership_conflict', paths: ['context/business-map-capabilities.json', 'solutions.json'],
      overrides: { 'context/business-map-capabilities.json': json({ version: 1, capabilities: [{ solution_id: 'foreign', name: 'Foreign' }] }) } },
  ];
  for (const { code, paths, key, overrides } of cases) {
    const tree = { ...ORG_FILES, ...overrides };
    const dir = pulled(t, { tree });
    const entryNames = () => readdirSync(dir, { recursive: true }).sort();
    const before = entryNames();
    const state = readFileSync(join(dir, '.cynap/state.json'));
    const apply = ['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG];
    for (const args of [[...apply, '--dry-run'], apply, apply]) {
      const { status, report, stdout } = run(args, { cwd: dir });
      assert.equal(status, 1, stdout);
      assert.equal(report.code, code);
      assert.deepEqual(report.paths, paths);
      assert.equal(report.key, key);
      assert.equal(report.org, ORG);
      assert.equal(report.parent, 'sha-parent');
      assert.equal(report.appId, 'pipeline-crm');
      assert.match(report.pluginVersion, /^\d+\.\d+\.\d+$/);
      assert.match(report.next, /original build Request/);
      assert.ok(!stdout.includes(priorValue));
      assert.deepEqual(entryNames(), before);
      assert.deepEqual(snapshot(dir), tree);
      assert.deepEqual(readFileSync(join(dir, '.cynap/state.json')), state);
    }
  }
});

test('apply resumes cleanup for the exact accepted schema member and temporary suite', (t) => {
  const existingSuite = json({ id: 'pipeline-crm-schema-install', assertions: [{ op: 'file_exists', file: 'solutions.json' }] });
  const dir = pulled(t, { tree: { 'solutions.json': '[]\n', [TEMP_SUITE]: existingSuite } });
  const stage = 'checks/pipeline-crm-schema-install-1.check.json';
  const args = ['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG];
  const { status, report, stdout } = run([...args, '--dry-run'], { cwd: dir });
  assert.equal(status, 0, stdout);
  assert.deepEqual(stepPaths(report.step), { effect: 'schema', operations: [
    { op: 'create', path: 'context/schema.json' },
    { op: 'create', path: stage },
  ] });
  assert.equal(report.remainingSteps, 3);
  assert.throws(() => readFileSync(join(dir, 'context/schema.json')), /ENOENT/);
  const applied = run(args, { cwd: dir });
  assert.equal(applied.status, 0, applied.stdout);
  const schema = JSON.parse(readFileSync(join(dir, 'context/schema.json'), 'utf8'));
  assert.equal(schema.version, '2.0');
  assert.ok(schema.entities.some(({ type }) => type === 'sales_lead'));

  const schemaTree = Object.fromEntries(['solutions.json', 'context/schema.json', TEMP_SUITE, stage]
    .map((path) => [path, readFileSync(join(dir, path), 'utf8')]));
  assert.equal(evaluateChecks([JSON.parse(schemaTree[stage])], (path) =>
    path in schemaTree ? Buffer.from(schemaTree[path]) : null).status, 'pass');
  const fresh = pulled(t, { tree: schemaTree, base: SCHEMA_SHA });
  const ordinary = run([...args, '--dry-run'], { cwd: fresh });
  assert.equal(ordinary.status, 0, ordinary.stdout);
  assert.equal(ordinary.report.step.effect, 'app');
  assert.equal(ordinary.report.remainingSteps, 1);

  const receiptDir = mkdtempSync(join(tmpdir(), 'app-template-receipt-'));
  t.after(() => rmSync(receiptDir, { recursive: true, force: true }));
  const receiptPath = join(receiptDir, 'commit.json');
  const operations = report.step.operations.map(({ op, path }) => ({
    op, path, sha256: createHash('sha256').update(schemaTree[path]).digest('hex'), bytes: Buffer.byteLength(schemaTree[path]),
  }));
  const receipt = { ok: true, state: 'activated', operations };
  const resume = ['--resume-cleanup', SCHEMA_SHA, receiptPath];
  for (const invalid of [
    { ...receipt, state: 'pending' },
    { ...receipt, operations: [{ ...operations[0], op: 'update' }, operations[1]] },
    { ...receipt, operations: [operations[0], { ...operations[1], path: TEMP_SUITE, op: 'update' }] },
    { ...receipt, operations: [operations[0], { ...operations[1], sha256: 'b'.repeat(64) }] },
  ]) {
    writeFileSync(receiptPath, json(invalid));
    const refused = run([...args, ...resume], { cwd: fresh });
    assert.equal(refused.status, 1, refused.stdout);
    assert.equal(refused.report.code, 'input_invalid');
    assert.equal(readFileSync(join(fresh, stage), 'utf8'), schemaTree[stage]);
  }
  writeFileSync(receiptPath, json(receipt));
  const wrongBase = run([...args, '--resume-cleanup', 'b'.repeat(64), receiptPath], { cwd: fresh });
  assert.equal(wrongBase.status, 1, wrongBase.stdout);
  assert.equal(wrongBase.report.code, 'input_invalid');
  writeFileSync(receiptPath, json({ ...receipt, state: 'pending', commit: { request_id: 'request-1' } }));
  const cleanup = run([...args, ...resume], { cwd: fresh });
  assert.equal(cleanup.status, 0, cleanup.stdout);
  assert.deepEqual(stepPaths(cleanup.report.step), { effect: 'checks_cleanup', operations: [{ op: 'delete', path: stage }] });
  assert.throws(() => readFileSync(join(fresh, stage)), /ENOENT/);
  assert.equal(readFileSync(join(fresh, 'context/schema.json'), 'utf8'), schemaTree['context/schema.json']);
  assert.equal(readFileSync(join(fresh, TEMP_SUITE), 'utf8'), existingSuite);
  const cleanedTree = {
    'solutions.json': schemaTree['solutions.json'],
    'context/schema.json': schemaTree['context/schema.json'],
    [TEMP_SUITE]: existingSuite,
  };
  const appDir = pulled(t, { tree: cleanedTree });
  const app = run(args, { cwd: appDir });
  assert.equal(app.status, 0, app.stdout);
  assert.equal(app.report.step.effect, 'app');
  assert.equal(app.report.remainingSteps, 1);
  assert.throws(() => readFileSync(join(appDir, 'context/business-map-capabilities.json')), { code: 'ENOENT' });
  assert.equal(app.report.capabilityOwed.reference, 'owner-capability-publication');
  assert.deepEqual(app.report.capabilityOwed.rows.map(row => row.solution_id), ['pipeline-crm']);
  const finalSuite = JSON.parse(readFileSync(join(appDir, 'checks/pipeline-crm.check.json'), 'utf8'));
  assert.equal(evaluateChecks([finalSuite], (path) => {
    try {
      return readFileSync(join(appDir, path));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }).status, 'pass');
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
  for (const path of ['bin/cynap-app-template.mjs', 'bin/cynap-checks-core.mjs', 'lib', '.claude-plugin/plugin.json', template]) {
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

test('omits capability writes and preserves byte identity and owed rows across a plugin upgrade', (t) => {
  const dir = pulled(t);
  const scratch = mkdtempSync(join(tmpdir(), 'app-install-receipt-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const planPath = join(scratch, 'final.json');
  const receiptPath = join(scratch, 'receipt.json');
  const args = ['apply', 'pipeline-crm', '--expect', 'pipeline-crm', '--org', ORG, '--dry-run'];
  const first = run([...args, '--plan-output', planPath], { cwd: dir });
  assert.equal(first.status, 0, first.stdout);
  const operations = JSON.parse(readFileSync(planPath, 'utf8')).operations;
  assert.ok(operations.some(({ path }) => path === 'solutions.json'));
  assert.ok(!operations.some(({ path }) => path === 'context/business-map-capabilities.json'));
  assert.equal(first.report.capabilityOwed.reference, 'owner-capability-publication');
  assert.deepEqual(first.report.capabilityOwed.rows.map(row => row.solution_id), ['pipeline-crm']);
  const original = { ...first.report, producerVersion: '0.19.312' };
  writeFileSync(receiptPath, json(original));
  const verified = run([...args, '--resume-receipt', receiptPath], { cwd: dir });
  assert.equal(verified.status, 0, verified.stdout);
  assert.deepEqual(verified.report.plan, first.report.plan);
  assert.deepEqual(verified.report.capabilityOwed, first.report.capabilityOwed);
  assert.equal(verified.report.producerVersion, original.producerVersion);
  assert.equal(verified.report.verifierVersion, first.report.verifierVersion);
  writeFileSync(receiptPath, json({ ...original, templateDigest: 'a'.repeat(64) }));
  assert.equal(run([...args, '--resume-receipt', receiptPath], { cwd: dir }).report.code, 'input_invalid');
  // The receipt carries the first plan's joined entity types to every later step.
  assert.deepEqual(first.report.joinedSchemas, []);
  assert.deepEqual(verified.report.joinedSchemas, []);
  const { joinedSchemas: _dropped, ...unjoined } = original;
  writeFileSync(receiptPath, json(unjoined));
  assert.equal(run([...args, '--resume-receipt', receiptPath], { cwd: dir }).report.code, 'input_invalid');
});

test('handler templates own their schema and handlers, with no Record App', () => {
  const templates = readTemplates();
  assert.deepEqual([...templates.keys()].sort(), ['bookkeeper', 'pipeline-crm', 'secretary']);
  for (const appId of ['bookkeeper', 'secretary']) {
    const files = templates.get(appId);
    const read = (path) => JSON.parse(Buffer.from(files.get(path)));
    const solution = read('merge/solutions.entry.json');
    const schema = read('merge/schema.additions.json');
    assert.equal(read('app.json').id, appId);
    assert.equal(solution.solution_id, appId);
    assert.deepEqual([...solution.owned_schemas].sort(), schema.entities.map((entity) => entity.type).sort());
    assert.equal(files.has('merge/portal-record-app.json'), false);
    assert.equal(solution.automations.length, 2);
    for (const id of solution.automations) {
      for (const path of ['handler.ts', 'config.json', 'preview-input.json']) {
        assert.ok(files.has(`files/automations/handlers/${id}/${path}`));
      }
    }
  }
  const pipeline = templates.get('pipeline-crm');
  const record = JSON.parse(Buffer.from(pipeline.get('merge/portal-record-app.json')));
  assert.equal(record.solutionRef, 'pipeline-crm');
  assert.deepEqual([record.forms, record.actions, record.operationsConditions], [[], [], undefined]);
});
