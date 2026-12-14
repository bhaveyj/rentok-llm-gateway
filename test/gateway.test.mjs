import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { bearerHash, generateKey, hashKey } from '../dist/keys.js';
import { chatInput, formatUsd, openAiProvider } from '../dist/provider.js';

const config = {
  apiKey: 'test-provider-credential',
  model: 'test-model',
  timeoutMs: 1000,
  inputNanosPerToken: 750n,
  outputNanosPerToken: 4500n,
};
const input = { messages: [{ role: 'user', content: 'Hello' }] };

test('gateway keys stay distinct and only a valid bearer key is hashed', () => {
  const key = generateKey();
  assert.notEqual(key, generateKey());
  assert.equal(bearerHash(`bEaReR ${key}`), hashKey(key));
  assert.match(hashKey(key), /^[a-f0-9]{64}$/);
  assert.equal(bearerHash(`Bearer ${config.apiKey}`), null);
  assert.equal(bearerHash(`Bearer ${key} extra`), null);
});

test('chat accepts text messages and rejects caller-supplied provider controls', () => {
  assert.equal(chatInput.safeParse(input).success, true);
  assert.equal(chatInput.safeParse({ ...input, model: 'override' }).success, false);
  assert.equal(chatInput.safeParse({ ...input, stream: true }).success, false);
  assert.equal(chatInput.safeParse({ messages: [] }).success, false);
});

test('provider forwards a bounded chat and prices the usage returned by OpenAI', async () => {
  const provider = openAiProvider(config, async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(options.headers.authorization, `Bearer ${config.apiKey}`);
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), {
      model: config.model, messages: input.messages, stream: false, max_completion_tokens: 512,
    });

    return Response.json({
      model: config.model,
      choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 25, completion_tokens: 8 },
    });
  });

  const result = await provider.complete(input);
  assert.deepEqual(result, {
    status: 'succeeded', model: config.model,
    content: 'Hi', refusal: null, finishReason: 'stop', inputTokens: 25, outputTokens: 8, costNanos: 54750n,
  });
  assert.equal(formatUsd(result.costNanos), '0.000054750');
});

test('upstream errors and missing accounting produce a sanitized failure', async () => {
  let calls = 0;
  const provider = openAiProvider(config, async () => {
    calls += 1;
    return Response.json({ error: `Upstream details ${config.apiKey}` }, { status: 500 });
  });
  assert.deepEqual(await provider.complete(input), { status: 'provider_error' });
  assert.equal(calls, 1);

  const missingUsage = openAiProvider(config, async () => Response.json({
    model: config.model,
    choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }],
  }));
  assert.deepEqual(await missingUsage.complete(input), { status: 'provider_error' });
});

test('a provider timeout aborts the request with no retry', async () => {
  let calls = 0;
  const provider = openAiProvider({ ...config, timeoutMs: 10 }, async (_url, options) => {
    calls += 1;
    await delay(1000, null, { signal: options.signal });
  });
  assert.deepEqual(await provider.complete(input), { status: 'provider_timeout' });
  assert.equal(calls, 1);
});
