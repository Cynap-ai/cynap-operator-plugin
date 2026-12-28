// `cynap-app-template apply --resume-schema` in the BUNDLED CLI: a fresh node process over a pulled
// directory, reading a loopback server that answers like the operator proxy. The shipped templates
// are used as they are; a changed template is a copy of the plugin with changed files.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = 'bin/cynap-app-template.mjs';
const TEMPLATES = 'skills/install-an-app-template/templates';
const ORG = 'acme';
const SCHEMA = 'context/schema.json';
const TARGET = 'b'.repeat(64);
const EARLIER = 'c'.repeat(64);
const OTHER = 'd'.repeat(64);

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const typesOf = (schema) => JSON.parse(schema).entities.map(({ type }) => type);
const createTable = (type) => `CREATE TABLE IF NOT EXISTS typed_${type} (\n  id TEXT PRIMARY KEY,\n  type TEXT NOT NULL\n);`;

const templateTypes = (appId) =>
  JSON.parse(readFileSync(join(PLUGIN, TEMPLATES, appId, 'merge/schema.additions.json'), 'utf8')).entities;

const OWN = { type: 'other_thing', fields: [] };
const schemaFile = (entities) => json({ version: '2.0', org_slug: ORG, entities, relationships: [] });
const orgFiles = (schema) => ({
  ...(schema ? { [SCHEMA]: schema } : {}),
  'solutions.json': json([{ solution_id: 'other', status: 'active', owned_schemas: [] }]),
  'portal/config.json': json({ version: '2.0', orgSlug: ORG, generatedAt: 'x', theme: {}, navigation: { items: [] }, pages: [], recordApps: [] }),
});

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'app-template-resume-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readTree(root, dir = root) {
  return Object.fromEntries(readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.name === '.cynap') return [];
    return entry.isDirectory() ? Object.entries(readTree(root, path)) : [[relative(root, path), readFileSync(path, 'utf8')]];
  }));
}

/** A new empty directory holding a fresh /cynap-pull of `tree`. */
function pull(t, tree, base = TARGET) {
  const dir = scratch(t);
  for (const [path, text] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  mkdirSync(join(dir, '.cynap'), { recursive: true });
  writeFileSync(join(dir, '.cynap', 'state.json'),
    json({ org: ORG, base, files: Object.fromEntries(Object.entries(tree).map(([path, text]) => [path, sha256(text)])) }));
  return dir;
}

function run(args, { cwd, plugin = PLUGIN }) {
  const env = { ...process.env };
  delete env.CYNAP_OPERATOR_ORG;
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [realpathSync(join(plugin, BIN)), ...args], { cwd, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', fail);
    child.on('close', (status) => {
      assert.ok(stdout.startsWith('{'), `no report: ${stdout}${stderr}`);
      done({ status, report: JSON.parse(stdout) });
    });
  });
}

/** The operator proxy: `answers[tool](arguments)` in the MCP tool envelope. */
async function proxy(t, answers) {
  const calls = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const { id, params } = JSON.parse(body);
      calls.push(params);
      const answer = answers[params.name](params.arguments);
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(answer) }] } }));
    });
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, calls, stop: (done) => server.close(done) };
}

/**
 * What the server holds after the schema member of an install went live. The commit was written by
 * another person and carries no Request link.
 */
function history({ before, after, created, outcome = 'activated' }) {
  const entry = (sha, op, text, result) => ({
    commit_sha: sha, outcome: result, request_id: null, message: 'Pipeline CRM, Request 12', files: [{ op, path: SCHEMA, sha256: sha256(text) }],
  });
  const contents = { [TARGET]: after, ...(before ? { [EARLIER]: before } : {}) };
  return {
    log: [
      { commit_sha: OTHER, outcome: 'orphaned', request_id: null, message: 'x', files: null },
      entry(TARGET, before ? 'update' : 'create', after, outcome),
      ...(before ? [entry(EARLIER, 'update', before, 'ancestor')] : []),
    ],
    receipts: [{ org_slug: ORG, commit_sha: TARGET, attempt_id: 'x', status: 'verified', executed_ddl: created.map(createTable) }],
    view: (sha) => ({
      ok: true, state: 'unchained', position: null, changes_url: `/${ORG}/build?changes`,
      commit: { parent: null, message: 'x', intent: null, author_type: 'user', author_id: 'someone-else', request_id: null },
      operations: [{ op: 'update', path: SCHEMA, encoding: 'utf8', content: contents[sha] }],
    }),
  };
}

const serve = (t, held) => proxy(t, {
  workspace_log: () => ({ ok: true, commits: held.log, next_cursor: null, scanned: held.log.length }),
  workspace_receipts: ({ commit }) => ({ ok: true, commit_sha: commit, receipts: held.receipts }),
  workspace_get_commit: ({ sha }) => held.view(sha),
});

const applyArgs = (appId, ...more) => ['apply', appId, '--expect', appId, '--org', ORG, ...more];

/** Applies step after step, each on a fresh pull, and returns the finished tree. */
async function finish(t, appId, start, resume, options = {}) {
  let tree = start;
  const effects = [];
  for (let left = 10; left > 0; left -= 1) {
    const dir = pull(t, tree);
    const { status, report } = await run(applyArgs(appId, ...resume), { cwd: dir, ...options });
    assert.equal(status, 0, JSON.stringify(report));
    if (report.installed) return { tree, effects };
    effects.push(report.step.effect);
    tree = readTree(dir);
  }
  throw new Error('the install did not finish');
}

function saveReceipt(t, report) {
  const path = join(scratch(t), 'receipt.json');
  writeFileSync(path, json(report));
  return path;
}

/** A complete uninterrupted install, and the tree right after its schema member. */
async function uninterrupted(t, appId, start) {
  const dir = pull(t, start);
  const first = await run(applyArgs(appId, '--dry-run'), { cwd: dir });
  assert.equal(first.status, 0, JSON.stringify(first.report));
  const receipt = saveReceipt(t, first.report);
  await run(applyArgs(appId, '--resume-receipt', receipt), { cwd: dir });
  const { tree } = await finish(t, appId, start, ['--resume-receipt', receipt]);
  return { receipt, stopped: readTree(dir), complete: tree };
}

const solution = (tree, appId) => JSON.parse(tree['solutions.json']).find(({ solution_id: id }) => id === appId);

/** The plugin with one changed template, as a newer release would ship it. */
function changedPlugin(t, appId, change) {
  const plugin = scratch(t);
  for (const path of ['bin', 'lib', '.claude-plugin/plugin.json', `${TEMPLATES}/${appId}`]) {
    mkdirSync(dirname(join(plugin, path)), { recursive: true });
    cpSync(join(PLUGIN, path), join(plugin, path), { recursive: true });
  }
  for (const [path, edit] of Object.entries(change)) {
    const file = join(plugin, TEMPLATES, appId, path);
    writeFileSync(file, edit(readFileSync(file, 'utf8')));
  }
  return plugin;
}

const editJson = (edit) => (text) => json(edit(JSON.parse(text)));

for (const appId of ['pipeline-crm', 'secretary']) {
  test(`${appId}: someone else finishes a stopped install with the same ownership as an uninterrupted one`, async (t) => {
    const [joined] = templateTypes(appId);
    const start = orgFiles(schemaFile([OWN, joined]));
    const { stopped, complete } = await uninterrupted(t, appId, start);
    const created = templateTypes(appId).map(({ type }) => type).filter((type) => type !== joined.type);
    const server = await serve(t, history({ before: start[SCHEMA], after: stopped[SCHEMA], created }));

    const dry = await run(applyArgs(appId, '--resume-schema', TARGET, '--proxy-url', server.url, '--dry-run'), { cwd: pull(t, stopped) });
    assert.equal(dry.status, 0, JSON.stringify(dry.report));
    assert.deepEqual(dry.report.joinedSchemas, [joined.type]);
    assert.deepEqual(dry.report.resumedFrom, { schemaCommit: TARGET, requestId: null, createdSchemas: [...created].sort() });

    // Its report is the new receipt: the later steps need no more server reads.
    const reads = server.calls.length;
    const finished = await finish(t, appId, stopped, ['--resume-receipt', saveReceipt(t, dry.report)]);
    assert.equal(server.calls.length, reads);
    assert.ok(!finished.effects.includes('schema'));
    assert.deepEqual(solution(finished.tree, appId), solution(complete, appId));
    assert.deepEqual([...solution(finished.tree, appId).owned_schemas].sort(), [...created].sort());
  });
}

test('a first schema: owns every created type, and removes the temporary suite', async (t) => {
  const appId = 'secretary';
  const { stopped, complete } = await uninterrupted(t, appId, orgFiles(null));
  const suite = Object.keys(stopped).find((path) => path.startsWith('checks/'));
  const created = templateTypes(appId).map(({ type }) => type);
  const server = await serve(t, history({ after: stopped[SCHEMA], created }));
  const stat = join(scratch(t), 'commit.json');
  writeFileSync(stat, json({
    ok: true, state: 'activated', commit: { request_id: null },
    operations: [SCHEMA, suite].map((path) => ({ op: 'create', path, sha256: sha256(stopped[path]) })),
  }));
  const dir = pull(t, stopped);
  const { status, report } = await run(
    applyArgs(appId, '--resume-schema', TARGET, '--proxy-url', server.url, '--resume-cleanup', TARGET, stat), { cwd: dir });
  assert.equal(status, 0, JSON.stringify(report));
  assert.equal(report.step.effect, 'checks_cleanup');
  assert.equal(existsSync(join(dir, suite)), false);
  const finished = await finish(t, appId, readTree(dir), ['--resume-receipt', saveReceipt(t, report)]);
  assert.deepEqual(solution(finished.tree, appId), solution(complete, appId));
  assert.deepEqual(solution(finished.tree, appId).owned_schemas.length, created.length);
});

test('a template that changed in between: the receipt refuses and points here, and the install finishes with the new bytes', async (t) => {
  const appId = 'secretary';
  const start = orgFiles(schemaFile([OWN]));
  const { receipt, stopped, complete } = await uninterrupted(t, appId, start);
  const [handler] = solution(complete, appId).automations;
  const path = `automations/handlers/${handler}/handler.ts`;
  const plugin = changedPlugin(t, appId, { [`files/${path}`]: (text) => `${text}// A later release.\n` });

  const refused = await run(applyArgs(appId, '--resume-receipt', receipt, '--dry-run'), { cwd: pull(t, stopped), plugin });
  assert.equal(refused.report.code, 'input_invalid');
  assert.match(refused.report.message, /template has changed/);
  assert.match(refused.report.next, /--resume-schema <schema-commit-sha>/);

  const created = templateTypes(appId).map(({ type }) => type);
  const server = await serve(t, history({ before: start[SCHEMA], after: stopped[SCHEMA], created, outcome: 'ancestor' }));
  const dry = await run(applyArgs(appId, '--resume-schema', TARGET, '--proxy-url', server.url, '--dry-run'), { cwd: pull(t, stopped), plugin });
  assert.equal(dry.status, 0, JSON.stringify(dry.report));
  assert.notEqual(dry.report.templateDigest, JSON.parse(readFileSync(receipt, 'utf8')).templateDigest);
  const finished = await finish(t, appId, stopped, ['--resume-receipt', saveReceipt(t, dry.report)], { plugin });
  assert.match(finished.tree[path], /A later release/);
  assert.deepEqual(solution(finished.tree, appId), solution(complete, appId));
});

test('finds the commit and its earlier writer across log pages', async (t) => {
  const appId = 'pipeline-crm';
  const start = orgFiles(schemaFile([OWN]));
  const { stopped } = await uninterrupted(t, appId, start);
  const held = history({ before: start[SCHEMA], after: stopped[SCHEMA], created: templateTypes(appId).map(({ type }) => type) });
  const cursors = [];
  const server = await proxy(t, {
    workspace_log: ({ path, after }) => {
      assert.equal(path, SCHEMA);
      cursors.push(after ?? null);
      const at = after ? held.log.findIndex((entry) => entry.commit_sha === after) + 1 : 0;
      return { ok: true, commits: [held.log[at]], next_cursor: at + 1 < held.log.length ? held.log[at].commit_sha : null, scanned: 1 };
    },
    workspace_receipts: ({ commit }) => ({ ok: true, commit_sha: commit, receipts: held.receipts }),
    workspace_get_commit: ({ sha }) => held.view(sha),
  });
  const { status, report } = await run(applyArgs(appId, '--resume-schema', TARGET, '--proxy-url', server.url, '--dry-run'), { cwd: pull(t, stopped) });
  assert.equal(status, 0, JSON.stringify(report));
  assert.deepEqual(cursors, [null, OTHER, TARGET]);
  assert.deepEqual(report.joinedSchemas, []);
});

test('every refusal has its own message and next step, and writes nothing', async (t) => {
  const appId = 'secretary';
  const types = templateTypes(appId).map(({ type }) => type);
  const start = orgFiles(schemaFile([OWN]));
  const { stopped, complete } = await uninterrupted(t, appId, start);
  const held = history({ before: start[SCHEMA], after: stopped[SCHEMA], created: types });
  const withEntry = (sha, patch) => ({ ...held, log: held.log.map((entry) => (entry.commit_sha === sha ? { ...entry, ...patch } : entry)) });
  const withReceipt = (patch) => ({ ...held, receipts: [{ ...held.receipts[0], ...patch }] });
  const withView = (sha, patch) => ({ ...held, view: (asked) => (asked === sha ? { ...held.view(sha), ...patch } : held.view(asked)) });
  const [handler] = solution(complete, appId).automations;
  const liveHandler = Object.fromEntries(Object.entries(complete).filter(([path]) => path.startsWith(`automations/handlers/${handler}/`)));
  const solutionTypes = (edit) => editJson((entry) => ({ ...entry, owned_schemas: edit(entry.owned_schemas) }));
  const cases = {
    'a pending commit': { held: withEntry(TARGET, { outcome: 'pending' }), message: /is pending, not live/, next: /Discard/ },
    'a discarded commit': { held: withEntry(TARGET, { outcome: 'orphaned' }), message: /is orphaned, not live/, next: /workspace_log/ },
    'a commit that is not in the log': { held: { ...held, log: held.log.slice(2) }, message: /is not a commit of this Org/, next: /workspace_log/ },
    'an unreadable commit': { held: withEntry(TARGET, { files: null }), message: /cannot say what b+ did/, next: /hand off/ },
    'an unreadable earlier commit': { held: withEntry(EARLIER, { files: null }), message: /cannot say what c+ did/, next: /hand off/ },
    'no earlier version of an updated schema': { held: { ...held, log: held.log.slice(0, 2) }, message: /no earlier version/, next: /hand off/ },
    'a commit view of another Org': { held: withView(TARGET, { changes_url: '/globex/build?changes' }), message: /is not a commit of acme/, next: /workspace_log/ },
    'a refused earlier commit read': { held: withView(EARLIER, { ok: false, code: 'operations_unavailable', message: 'gone' }), message: /operations_unavailable/, next: /run the same command again/ },
    'content that differs from the log': { held: withEntry(EARLIER, { files: [{ op: 'update', path: SCHEMA, sha256: 'e'.repeat(64) }] }), message: /differs from the commit log/, next: /hand off/ },
    'no receipt': { held: { ...held, receipts: [] }, message: /no verified activation receipt/, next: /hand off/ },
    'an unverified receipt': { held: withReceipt({ status: 'failed' }), message: /no verified activation receipt/, next: /hand off/ },
    'a receipt of another Org': { held: withReceipt({ org_slug: 'globex' }), message: /name another Org or commit/, next: /hand off/ },
    'a new type without its table': { held: withReceipt({ executed_ddl: [] }), message: new RegExp(`disagree about: .*${types[0]}`), next: /hand off/ },
    'a table for a type the Org already had': {
      held: withReceipt({ executed_ddl: [...types, 'other_thing'].map(createTable) }), message: /disagree about: typed_other_thing/, next: /hand off/,
    },
    'a created type gone from the template': {
      held, message: new RegExp(`no longer declares.*: ${types[0]}`), next: /hand off/,
      plugin: changedPlugin(t, appId, {
        'merge/solutions.entry.json': solutionTypes((owned) => owned.filter((type) => type !== types[0])),
        'merge/schema.additions.json': editJson((schema) => ({ ...schema, entities: schema.entities.filter(({ type }) => type !== types[0]),
          relationships: (schema.relationships ?? []).filter((rel) => rel.source_entity !== types[0] && rel.target_entity !== types[0]) })),
      }),
    },
    'a new type in the template': {
      held, message: /adds record types or relationships/, next: /hand off/,
      plugin: changedPlugin(t, appId, {
        'merge/solutions.entry.json': solutionTypes((owned) => [...owned, 'secretary_extra']),
        'merge/schema.additions.json': editJson((schema) => ({ ...schema, entities: [...schema.entities, { ...schema.entities[0], type: 'secretary_extra' }] })),
      }),
    },
    'a changed live definition': {
      held, code: 'merge_conflict', message: /./, next: /conflict to the Owner/,
      plugin: changedPlugin(t, appId, {
        'merge/schema.additions.json': editJson((schema) => ({ ...schema, entities: schema.entities.map((entity, at) => (at === 0 ? { ...entity, description: 'Changed.' } : entity)) })),
      }),
    },
    'a changed live handler': {
      held, code: 'merge_conflict', message: /differs from the template/, next: /conflict to the Owner/, tree: { ...stopped, ...liveHandler },
      plugin: changedPlugin(t, appId, { [`files/automations/handlers/${handler}/handler.ts`]: (text) => `${text}// A later release.\n` }),
    },
  };
  for (const [name, { held: answers, tree = stopped, plugin, code = 'input_invalid', message, next }] of Object.entries(cases)) {
    const server = await serve(t, answers);
    const dir = pull(t, tree);
    const { status, report } = await run(applyArgs(appId, '--resume-schema', TARGET, '--proxy-url', server.url), { cwd: dir, plugin });
    assert.equal(status, 1, name);
    assert.equal(report.code, code, `${name}: ${report.message}`);
    assert.match(report.message, message, name);
    assert.match(report.next, next, name);
    assert.deepEqual(readTree(dir), tree, name);
  }
});

test('a changed live temporary suite and an unreachable proxy refuse', async (t) => {
  const appId = 'secretary';
  const { stopped } = await uninterrupted(t, appId, orgFiles(null));
  const suite = Object.keys(stopped).find((path) => path.startsWith('checks/'));
  const tree = { ...stopped, [suite]: json({ ...JSON.parse(stopped[suite]), description: 'Edited.' }) };
  const stat = join(scratch(t), 'commit.json');
  writeFileSync(stat, json({ ok: true, state: 'activated', commit: {},
    operations: [SCHEMA, suite].map((path) => ({ op: 'create', path, sha256: sha256(tree[path]) })) }));
  const server = await serve(t, history({ after: stopped[SCHEMA], created: typesOf(stopped[SCHEMA]) }));
  const edited = await run(applyArgs(appId, '--resume-schema', TARGET, '--proxy-url', server.url, '--resume-cleanup', TARGET, stat), { cwd: pull(t, tree) });
  assert.equal(edited.report.code, 'input_invalid');
  assert.match(edited.report.message, /cleanup does not match/);
  assert.match(edited.report.next, /conflict to the Owner/);

  await new Promise((closed) => server.stop(closed));
  const down = await run(applyArgs(appId, '--resume-schema', TARGET, '--proxy-url', server.url), { cwd: pull(t, stopped) });
  assert.equal(down.report.code, 'input_invalid');
  assert.match(down.report.message, /the commit log could not be read: no operator proxy is listening/);
  assert.match(down.report.next, /cynap-status/);
});

test('--resume-schema takes one commit SHA and excludes --resume-receipt', async (t) => {
  const cwd = pull(t, orgFiles(null));
  for (const [args, message] of [
    [['--resume-schema', 'abc'], /once with a schema commit SHA/],
    [['--resume-schema', TARGET, '--resume-schema', TARGET], /once with a schema commit SHA/],
    [['--resume-schema', TARGET, '--resume-receipt', 'receipt.json'], /pass only one/],
  ]) {
    const { status, report } = await run(applyArgs('secretary', ...args), { cwd });
    assert.equal(status, 1);
    assert.equal(report.code, 'input_invalid');
    assert.match(report.message, message);
  }
});

test('--resume-receipt names the cause of each refusal', async (t) => {
  const cwd = pull(t, orgFiles(null));
  const { report: good } = await run(applyArgs('secretary', '--dry-run'), { cwd });
  const { joinedSchemas: _joined, ...unjoined } = good;
  for (const [receipt, message] of [
    [{ ...good, org: 'globex' }, /another Org/],
    [{ ...good, appId: 'pipeline-crm' }, /another App/],
    [{ ...good, templateDigest: 'a'.repeat(64) }, /template has changed/],
    [{ ...good, producerVersion: 'next' }, /plugin version/],
    [{ ...good, generatedAt: 'yesterday' }, /when it was written/],
    [unjoined, /joined entity types/],
  ]) {
    const { report } = await run(applyArgs('secretary', '--dry-run', '--resume-receipt', saveReceipt(t, receipt)), { cwd });
    assert.equal(report.code, 'input_invalid');
    assert.match(report.message, message);
    assert.match(report.next, /--resume-schema/);
  }
  const missing = await run(applyArgs('secretary', '--dry-run', '--resume-receipt', '/nonexistent/receipt.json'), { cwd });
  assert.match(missing.report.message, /unreadable/);
});
