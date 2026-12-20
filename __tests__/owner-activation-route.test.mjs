// POST /owner-activation: a caller's bad request is 400; an upstream or transport failure is 502.
// Pure `node --test`, no real network: the route's call goes through the real
// requestOwnerActivation with an injected fetchImpl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import {
  CONTROL_HEADER, OWNER_ACTIVATION_PATH, createProxyServer, requestOwnerActivation,
} from '../bin/operator-proxy.mjs';

const NONCE = 'owner-activation-nonce';

function post(port, body) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: OWNER_ACTIVATION_PATH, method: 'POST',
        headers: { 'Content-Type': 'application/json', [CONTROL_HEADER]: NONCE } },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function withServer(fetchImpl, fn) {
  const calls = [];
  const server = createProxyServer({
    mcpHost: 'https://mcp.example',
    mcpPath: '/mcp/operator',
    tokenManager: { getToken: async () => 'unused-token' },
    orgSlug: 'acme',
    orgId: 'org_acme',
    mintHost: 'https://portal.example',
    getAuthHeaders: () => ({ Authorization: 'Bearer octk_cred' }),
    pluginVersion: '9.9.9',
    controlNonce: NONCE,
    requestOwnerActivation: (throughSha) => requestOwnerActivation({
      mintHost: 'https://portal.example', throughSha, getAuthHeaders: () => ({ Authorization: 'Bearer octk_cred' }),
      pluginVersion: '9.9.9', open: () => {},
      fetchImpl: async (url, init) => { calls.push(url); return fetchImpl(url, init); },
    }),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await fn(server.address().port, calls);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const unreachable = async () => { throw new Error('upstream must not be called'); };

test('a non-JSON body is 400 invalid_request and never reaches upstream', async () => {
  await withServer(unreachable, async (port, calls) => {
    assert.deepEqual(await post(port, 'not-json'), { status: 400, body: { error: 'invalid_request' } });
    assert.deepEqual(calls, []);
  });
});

test('a malformed commit sha is 400 invalid_commit_sha and never reaches upstream', async () => {
  await withServer(unreachable, async (port, calls) => {
    assert.deepEqual(await post(port, JSON.stringify({ through_sha: 'nothex' })),
      { status: 400, body: { error: 'invalid_commit_sha' } });
    assert.deepEqual(calls, []);
  });
});

test('an upstream transport failure on a valid request is 502 activation_failed', async () => {
  const fail = async () => { throw new TypeError('fetch failed'); };
  await withServer(fail, async (port, calls) => {
    assert.deepEqual(await post(port, JSON.stringify({ through_sha: 'a'.repeat(64) })),
      { status: 502, body: { error: 'activation_failed' } });
    assert.equal(calls.length, 1);
  });
});
