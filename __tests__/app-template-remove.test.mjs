// `cynap-app-template remove` in the BUNDLED CLI, run as an operator runs it: a fresh node
// process over a pulled directory, with the real shipped templates. The planner's own rules are tested in
// the SDK; here each refusal must also leave every file of the pull untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cynap-app-template.mjs');
const ORG = 'acme';
const APP = 'pipeline-crm';
const SUITE = `checks/${APP}.check.json`;
const TEMPORARY = `checks/${APP}-uninstall.check.json`;
const SOLUTIONS = 'solutions.json';
const PORTAL = 'portal/config.json';
const SCHEMA = 'context/schema.json';
const CAPABILITIES = 'context/business-map-capabilities.json';

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const OTHER_APP = { id: 'other.page', solutionRef: 'other', route: '/other', actions: [] };
const ORG_TREE = {
  [SCHEMA]: json({ version: '2.0', org_slug: ORG, entities: [{ type: 'other_thing', fields: [] }], relationships: [] }),
  [SOLUTIONS]: json([{ solution_id: 'other', status: 'active', owned_schemas: ['other_thing'] }]),
  [CAPABILITIES]: json({ version: 1, capabilities: [{ solution_id: 'other', name: 'Other' }] }),
  [PORTAL]: json({ version: '2.0', orgSlug: ORG, generatedAt: 'x', theme: {}, navigation: { items: [] }, pages: [], recordApps: [OTHER_APP] }),
};

function temporaryDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'app-template-remove-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A directory shaped exactly like a fresh /cynap-pull of `tree`. */
function pulled(t, tree) {
  const root = temporaryDir(t);
  for (const [path, text] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const files = Object.fromEntries(Object.entries(tree).map(([path, text]) => [path, createHash('sha256').update(text).digest('hex')]));
  mkdirSync(join(root, '.cynap'));
  writeFileSync(join(root, '.cynap', 'state.json'), json({ org: ORG, base: 'sha-parent', files }));
  return root;
}

/** Every file below `root`, with its text. */
function readAll(root) {
  return Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name)).sort().map((path) => [path.slice(root.length + 1), readFileSync(path, 'utf8')]));
}
const treeOf = (root) => Object.fromEntries(Object.entries(readAll(root)).filter(([path]) => !path.startsWith('.cynap/')));

function run(verb, dir, { app = APP, args = [] } = {}) {
  const { CYNAP_OPERATOR_ORG: _org, ...env } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath,
    [BIN, verb, app, '--expect', app, '--org', ORG, '--dir', dir, ...args], { cwd: tmpdir(), env, encoding: 'utf8' });
  assert.doesNotThrow(() => JSON.parse(stdout), `${stdout}${stderr}`);
  return { status, stdout, report: JSON.parse(stdout) };
}

/** Runs a verb to its end the way an operator does: one step, a push, a fresh pull. */
function runAll(t, verb, tree) {
  const steps = [];
  for (let current = tree; steps.length < 5;) {
    const dir = pulled(t, current);
    const { status, report, stdout } = run(verb, dir);
    assert.equal(status, 0, stdout);
    if (report.step) steps.push({ effect: report.step.effect, operations: report.step.operations });
    current = treeOf(dir);
    if (!report.step || report.remainingSteps === 1) return { tree: current, steps };
  }
  throw new Error(`${verb} did not end`);
}

/** The saved `workspace_get_commit` answer for a commit that wrote `operations`. */
const commitView = (tree, operations, over = {}) => ({
  ok: true, state: 'activated', changes_url: `https://app.example/${ORG}/changes`, activation_entrance: 'grant',
  commit: { parent: 'p', message: 'install', request_id: 'request-9' },
  operations: operations.map(({ op, path }) => ({ op, path, encoding: 'utf8', content: tree[path] })), ...over,
});

const edit = (tree, path, change) => ({ ...tree, [path]: json(change(JSON.parse(tree[path]))) });
const editRecordApp = (tree, change) => edit(tree, PORTAL, (portal) => ({
  ...portal, recordApps: portal.recordApps.map((app) => (app.solutionRef === APP ? { ...app, ...change } : app)) }));

function mustRefuse(t, tree, code, { paths, ...options } = {}) {
  const dir = pulled(t, tree);
  const before = readAll(dir);
  const { status, report, stdout } = run('remove', dir, options);
  assert.equal(status, 1, stdout);
  assert.equal(report.ok, false);
  assert.equal(report.code, code, stdout);
  if (paths) assert.deepEqual(report.paths, paths);
  assert.deepEqual(readAll(dir), before, 'a refusal changed the pulled directory');
  return report;
}

test('remove writes one member at a time, keeps the records schema, and leaves no App entry', (t) => {
  const installed = runAll(t, 'apply', ORG_TREE).tree;
  const removed = runAll(t, 'remove', installed);
  assert.deepEqual(removed.steps.map(({ effect, operations }) => [effect, ...operations.map(({ op, path }) => `${op} ${path}`)]), [
    ['checks_swap', `delete ${SUITE}`, `create ${TEMPORARY}`],
    ['app_removal', `update ${SOLUTIONS}`, `update ${PORTAL}`],
    ['checks_cleanup', `delete ${TEMPORARY}`],
  ]);
  assert.equal(removed.tree[SCHEMA], installed[SCHEMA]);
  assert.deepEqual(JSON.parse(removed.tree[SOLUTIONS]), JSON.parse(ORG_TREE[SOLUTIONS]));
  assert.deepEqual(JSON.parse(removed.tree[PORTAL]).recordApps, [OTHER_APP]);
  assert.deepEqual(Object.keys(removed.tree).sort(), Object.keys(ORG_TREE).sort());
  mustRefuse(t, removed.tree, 'app_not_installed');
});

test('remove --dry-run reports the whole plan and writes nothing; the run then writes that first step only', (t) => {
  const dir = pulled(t, runAll(t, 'apply', ORG_TREE).tree);
  const before = readAll(dir);
  const planned = run('remove', dir, { args: ['--dry-run'] });
  assert.equal(planned.status, 0, planned.stdout);
  assert.deepEqual(readAll(dir), before);
  const { plan, step, ...report } = planned.report;
  assert.deepEqual(report, { ok: true, appId: APP, org: ORG, parent: 'sha-parent', pluginVersion: report.pluginVersion,
    requiredSeat: 'operator', dryRun: true, template_is_newer: false, remainingSteps: 3 });
  assert.deepEqual(plan.map(({ effect }) => effect), ['checks_swap', 'app_removal', 'checks_cleanup']);
  assert.deepEqual(step, plan[0]);
  assert.ok(!planned.stdout.includes('file_exists'), 'the plan printed file contents');

  const applied = run('remove', dir);
  assert.deepEqual(applied.report.step, step);
  const after = readAll(dir);
  assert.equal(after['.cynap/state.json'], before['.cynap/state.json']);
  assert.equal(after[SUITE], undefined);
  assert.deepEqual(JSON.parse(after[TEMPORARY]).assertions.map(({ file }) => file), [SOLUTIONS, PORTAL]);
  assert.equal(after[SOLUTIONS], before[SOLUTIONS]);
  assert.equal(after[PORTAL], before[PORTAL]);
});

test('every planner refusal writes nothing', (t) => {
  const { tree } = runAll(t, 'apply', ORG_TREE);
  mustRefuse(t, ORG_TREE, 'app_not_installed');
  mustRefuse(t, tree, 'uninstall_unsupported', { app: 'bookkeeper' });
  mustRefuse(t, tree, 'uninstall_unsupported', { app: 'secretary' });
  mustRefuse(t, editRecordApp(tree, { title: 'Edited by hand' }), 'remove_target_diverged', { paths: [PORTAL] });
  mustRefuse(t, edit(tree, PORTAL, (portal) => ({ ...portal, navigation: { items: [{ label: 'CRM', path: '/pipeline' }] } })), 'app_still_referenced');
  const suite = 'checks/other.check.json';
  mustRefuse(t, { ...tree, [suite]: json({ id: 'other', assertions: [{ op: 'json_array_length', file: SOLUTIONS, path: '$', length: 2 }] }) },
    'app_still_referenced', { paths: [suite] });
  mustRefuse(t, { ...tree, 'checks/broken.check.json': '{' }, 'app_still_referenced', { paths: ['checks/broken.check.json'] });
  mustRefuse(t, edit(tree, CAPABILITIES, (map) => ({ ...map, capabilities: [...map.capabilities, { solution_id: APP, name: 'CRM' }] })),
    'capability_row_present', { paths: [CAPABILITIES] });
});

test('--installed-commit removes an App older than the template, and no other commit counts as the install', (t) => {
  const { tree, steps } = runAll(t, 'apply', ORG_TREE);
  const operations = steps.at(-1).operations;
  // What an older template installed: the same App under another title.
  const older = editRecordApp(tree, { title: 'An older title' });
  const file = join(temporaryDir(t), 'commit.json');
  const withCommit = (view, extra = []) => {
    writeFileSync(file, json(view));
    return { args: ['--installed-commit', file, ...extra] };
  };
  mustRefuse(t, older, 'remove_target_diverged', { paths: [PORTAL] });

  const { status, report, stdout } = run('remove', pulled(t, older), withCommit(commitView(older, operations), ['--dry-run']));
  assert.equal(status, 0, stdout);
  assert.equal(report.template_is_newer, true);
  assert.equal(report.installRequestId, 'request-9');
  assert.equal(report.remainingSteps, 3);

  const refusals = {
    'the edit of the page': [commitView(older, [{ op: 'update', path: PORTAL }]), 'remove_target_diverged'],
    'an abandoned install': [commitView(older, operations, { state: 'orphaned' }), 'remove_target_diverged'],
    'an App edited after the install': [commitView(tree, operations), 'remove_target_diverged'],
    'another Org': [commitView(older, operations, { changes_url: '/other-org/changes' }), 'input_invalid'],
    'no Org': [commitView(older, operations, { changes_url: undefined }), 'input_invalid'],
    'a truncated view': [commitView(older, operations, { truncated: true }), 'input_invalid'],
    'a refusal': [{ ok: false, code: 'not_found' }, 'input_invalid'],
    'a stat-only view': [commitView({}, operations), 'input_invalid'],
    'content that is not base64': [commitView(older, operations, { operations: [{ op: 'create', path: SUITE, encoding: 'base64', content: '*' }] }), 'input_invalid'],
  };
  for (const [name, [view, code]] of Object.entries(refusals)) {
    assert.equal(mustRefuse(t, older, code, withCommit(view)).code, code, name);
  }
  mustRefuse(t, older, 'input_invalid', { args: ['--installed-commit', join(dirname(file), 'missing.json')] });
});

test('remove keeps the workdir and pin rules of apply', (t) => {
  const { tree } = runAll(t, 'apply', ORG_TREE);
  mustRefuse(t, tree, 'template_not_released', { app: 'no-such-app' });
  mustRefuse(t, tree, 'input_invalid', { args: ['--plan-output', 'x.json', '--dry-run'] });
  const dirty = pulled(t, tree);
  writeFileSync(join(dirty, SOLUTIONS), '[]\n');
  const before = readAll(dirty);
  const { status, report } = run('remove', dirty);
  assert.equal(status, 1);
  assert.equal(report.code, 'workdir_dirty');
  assert.deepEqual(readAll(dirty), before);
});
