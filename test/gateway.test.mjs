import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { bearerHash, generateKey, hashKey } from '../dist/keys.js';
import { geminiProvider } from '../dist/gemini.js';
import { chatInput, formatUsd, openAiProvider } from '../dist/provider.js';
import { completeWithFallback } from '../dist/routing.js';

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
  assert.deepEqual(await provider.complete(input), { status: 'provider_error', retryable: true });
  assert.equal(calls, 1);

  const missingUsage = openAiProvider(config, async () => Response.json({
    model: config.model,
    choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }],
  }));
  assert.deepEqual(await missingUsage.complete(input), { status: 'provider_error', retryable: false });
});

test('a provider timeout aborts the request with no retry', async () => {
  let calls = 0;
  const provider = openAiProvider({ ...config, timeoutMs: 10 }, async (_url, options) => {
    calls += 1;
    await delay(1000, null, { signal: options.signal });
  });
  assert.deepEqual(await provider.complete(input), { status: 'provider_timeout', retryable: true });
  assert.equal(calls, 1);
});

test('Gemini translates chat roles and prices visible output plus thinking tokens', async () => {
  const model = 'gemini-3.5-flash-lite';
  const adapter = geminiProvider({ ...config, model, inputNanosPerToken: 300n, outputNanosPerToken: 2500n }, async (url, options) => {
    assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`);
    assert.equal(options.headers['x-goog-api-key'], config.apiKey);
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), {
      contents: [
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi!' }] },
        { role: 'user', parts: [{ text: 'Continue' }] },
      ],
      systemInstruction: { parts: [{ text: 'Be brief' }] },
      generationConfig: { maxOutputTokens: 512 },
    });
    return Response.json({
      modelVersion: model,
      candidates: [{
        content: { parts: [{ text: 'internal thought', thought: true }, { text: 'Gemini reply' }] },
        finishReason: 'STOP',
      }],
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 6, thoughtsTokenCount: 4 },
    });
  });

  const result = await adapter.complete({
    messages: [{ role: 'system', content: 'Be brief' }, ...input.messages,
      { role: 'assistant', content: 'Hi!' }, { role: 'user', content: 'Continue' }],
  });
  assert.deepEqual(result, {
    status: 'succeeded', model, content: 'Gemini reply', refusal: null, finishReason: 'stop',
    inputTokens: 20, outputTokens: 10, costNanos: 31000n,
  });
});

test('a terminal primary error leaves the standby unused', async () => {
  const primary = openAiProvider(config, async () => Response.json({ error: 'Invalid key' }, { status: 401 }));
  let fallbackCalls = 0;
  const standby = geminiProvider(config, async () => {
    fallbackCalls += 1;
    return new Response(null, { status: 503 });
  });
  const completion = await completeWithFallback(primary, standby, input);
  assert.equal(fallbackCalls, 0);
  assert.equal(completion.provider, 'openai');
  assert.deepEqual(completion.result, { status: 'provider_error', retryable: false });
});
