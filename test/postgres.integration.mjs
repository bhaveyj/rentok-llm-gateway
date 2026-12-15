import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../dist/app.js';
import { geminiProvider } from '../dist/gemini.js';
import { generateKey, hashKey } from '../dist/keys.js';
import { openAiProvider } from '../dist/provider.js';
import { GatewayStore, migrate } from '../dist/store.js';

test('gateway HTTP lifecycle with a real PostgreSQL database', async (t) => {
  const connectionString = process.env.TEST_DATABASE_URL;
  assert.ok(connectionString, 'Set TEST_DATABASE_URL to a PostgreSQL database for integration tests.');
  const admin = new Pool({ connectionString, connectionTimeoutMillis: 3000 });
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  t.after(() => admin.end());
  await admin.query(`CREATE SCHEMA ${schema}`);

  const pool = new Pool({ connectionString, options: `-c search_path=${schema}`, connectionTimeoutMillis: 3000 });
  t.after(async () => {
    await pool.end();
    const cleanup = new Pool({ connectionString, connectionTimeoutMillis: 3000 });
    try {
      await cleanup.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await cleanup.end();
    }
  });

  await migrate(pool);
  await migrate(pool);
  const store = new GatewayStore(pool);
  const firstKey = generateKey();
  const secondKey = generateKey();
  const firstId = await store.createKey(hashKey(firstKey), 'final-slot test', 1);
  const secondId = await store.createKey(hashKey(secondKey), 'provider-failure test', 2);
  const provider = {
    name: 'openai',
    model: 'test-model',
    calls: 0,
    async complete({ messages }) {
      this.calls += 1;
      if (messages[0].content === 'timeout') return { status: 'provider_timeout' };
      if (messages[0].content === 'fail') return { status: 'provider_error' };
      return {
        status: 'succeeded', model: this.model, content: 'ok', refusal: null, finishReason: 'stop',
        inputTokens: 25, outputTokens: 8, costNanos: 54750n,
      };
    },
  };

  const server = createApp(store, provider).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  function chat(key, content = 'hi') {
    const headers = { 'content-type': 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    return fetch(`${base}/v1/chat/completions`, {
      method: 'POST', headers, body: JSON.stringify({ messages: [{ role: 'user', content }] }),
    });
  }

  async function usage(key) {
    const response = await fetch(`${base}/usage`, { headers: { authorization: `Bearer ${key}` } });
    assert.equal(response.status, 200);
    return response.json();
  }

  await t.test('the dashboard and its assets are available at the normal entry point', async () => {
    const root = await fetch(base);
    assert.equal(root.status, 200);
    assert.match(root.headers.get('content-type'), /text\/html/);
    assert.match(await root.text(), /Gateway Playground/);
    const dashboardScript = await fetch(`${base}/assets/dashboard.js`);
    assert.match(dashboardScript.headers.get('content-type'), /javascript/);
    assert.match(await dashboardScript.text(), /\/v1\/chat\/completions/);
  });

  await t.test('invalid keys and invalid input do not spend requests', async () => {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    assert.equal((await chat()).status, 401);
    assert.equal((await chat(generateKey())).status, 401);
    assert.equal((await chat(firstKey, '')).status, 400);
    assert.equal((await usage(firstKey)).requests_remaining, 1);
    assert.equal(provider.calls, 0);
  });

  await t.test('concurrent calls for one slot admit exactly one and save usage before returning', async () => {
    const responses = await Promise.all([chat(firstKey), chat(firstKey)]);
    const records = await Promise.all(responses.map(async (response) => ({
      status: response.status, requestId: response.headers.get('x-request-id'), body: await response.json(),
    })));
    assert.deepEqual(records.map((response) => response.status).sort(), [200, 429]);
    const success = records.find((record) => record.status === 200);
    assert.equal(success.body.id, success.requestId);
    assert.equal(success.body.usage.estimated_cost_usd, '0.000054750');
    assert.equal(records.find((record) => record.status === 429).body.error.code, 'budget_exhausted');
    assert.deepEqual(await usage(firstKey), {
      key_id: firstId,
      request_limit: 1, requests_used: 1, requests_remaining: 0,
      input_tokens: 25, output_tokens: 8, recorded_estimated_spend_usd: '0.000054750', requests_with_unknown_usage: 0, fallback_requests: 0,
    });
    assert.equal((await usage(secondKey)).requests_remaining, 2);
    assert.equal(provider.calls, 1);
  });

  await t.test('provider errors consume a slot and leave usage unknown', async () => {
    const timeout = await chat(secondKey, 'timeout');
    assert.equal(timeout.status, 504);
    assert.equal((await timeout.json()).error.code, 'provider_timeout');
    const failure = await chat(secondKey, 'fail');
    assert.equal(failure.status, 502);
    assert.equal((await failure.json()).error.code, 'provider_error');
    assert.equal((await chat(secondKey)).status, 429);
    assert.equal(provider.calls, 3);

    const report = await usage(secondKey);
    assert.equal(report.requests_used, 2);
    assert.equal(report.requests_with_unknown_usage, 2);
    assert.equal(report.recorded_estimated_spend_usd, '0.000000000');
    const { rows } = await pool.query('SELECT status, input_tokens, estimated_cost_nanos, started_at, completed_at FROM request_usage WHERE key_id = $1 ORDER BY started_at', [secondId]);
    assert.deepEqual(rows.map((row) => row.status), ['provider_timeout', 'provider_error']);
    for (const row of rows) {
      assert.equal(row.input_tokens, null);
      assert.equal(row.estimated_cost_nanos, null);
      assert.ok(row.completed_at >= row.started_at);
    }
  });

  await t.test('a failed pending insert rolls back the budget debit', async () => {
    const keyHash = hashKey(generateKey());
    await store.createKey(keyHash, 'rollback test', 2);
    const requestId = randomUUID();
    assert.equal(await store.reserve(keyHash, requestId, provider.model), 'admitted');
    await assert.rejects(store.reserve(keyHash, requestId, provider.model), { code: '23505' });
    assert.equal((await store.summary(keyHash)).requests_used, 1);
  });

  await t.test('an OpenAI rate limit falls back once and records both attempts against one slot', async (t) => {
    const model = 'gemini-3.5-flash-lite';
    const config = { apiKey: 'fixture', timeoutMs: 1000, inputNanosPerToken: 300n, outputNanosPerToken: 2500n };
    let primaryCalls = 0;
    let fallbackCalls = 0;
    const primary = openAiProvider({ ...config, model: 'test-openai' }, async () => {
      primaryCalls += 1;
      return Response.json({ error: { message: 'rate limit' } }, { status: 429 });
    });
    const fallback = geminiProvider({ ...config, model }, async () => {
      fallbackCalls += 1;
      return Response.json({
        candidates: [{ content: { parts: [{ text: 'Fallback reply' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 6, thoughtsTokenCount: 4 },
      });
    });

    const key = generateKey();
    const keyHash = hashKey(key);
    await store.createKey(keyHash, 'fallback test', 1);
    const fallbackServer = createApp(store, primary, fallback).listen(0, '127.0.0.1');
    await once(fallbackServer, 'listening');
    t.after(() => new Promise((resolve) => fallbackServer.close(resolve)));
    const route = `http://127.0.0.1:${fallbackServer.address().port}/v1/chat/completions`;
    const send = () => fetch(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'A small task' }] }),
    });

    const response = await send();
    assert.equal(response.status, 200);
    const completion = await response.json();
    assert.equal(completion.provider, 'gemini');
    assert.equal(completion.fallback_used, true);
    assert.equal(completion.usage.estimated_cost_usd, '0.000031000');
    const report = await usage(key);
    assert.equal(report.requests_used, 1);
    assert.equal(report.fallback_requests, 1);
    assert.equal(report.requests_with_unknown_usage, 1);
    assert.equal(report.recorded_estimated_spend_usd, '0.000031000');

    const persisted = await pool.query('SELECT provider_attempts FROM request_usage WHERE id = $1', [completion.id]);
    assert.deepEqual(persisted.rows[0]?.provider_attempts, [
      { provider: 'openai', model: 'test-openai', status: 'provider_error' },
      { provider: 'gemini', model, status: 'succeeded' },
    ]);
    assert.equal((await send()).status, 429);
    assert.equal(primaryCalls, 1);
    assert.equal(fallbackCalls, 1);
  });
});
