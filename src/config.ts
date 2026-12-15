import { z } from 'zod';

const defaultModel = 'gpt-5.4-mini-2026-03-17';
const defaultGeminiModel = 'gemini-3.5-flash-lite';
const priceSchema = z.string().regex(/^\d{1,6}(?:\.\d{1,3})?$/);

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} before starting.`);
  return value;
}

function integerEnv(name: string, fallback: number, min: number, max: number): number {
  const result = z.coerce.number().int().min(min).max(max).safeParse(process.env[name] ?? fallback);
  if (!result.success) throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  return result.data;
}

function priceNanos(name: string, standardPrice: string | undefined): bigint {
  const result = priceSchema.safeParse(process.env[name] ?? standardPrice);
  if (!result.success) throw new Error(`Set ${name} in USD per million tokens, with up to three decimal places.`);
  const [whole = '0', fraction = ''] = result.data.split('.');
  return BigInt(`${whole}${fraction.padEnd(3, '0')}`);
}

export function databaseUrl(): string {
  return requiredEnv('DATABASE_URL');
}

export function loadConfig() {
  const model = process.env.OPENAI_MODEL?.trim() || defaultModel;
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const geminiModel = process.env.GEMINI_MODEL?.trim() || defaultGeminiModel;
  return {
    databaseUrl: databaseUrl(),
    host: process.env.HOST?.trim() || '127.0.0.1',
    port: integerEnv('PORT', 3000, 1, 65535),
    provider: {
      apiKey: requiredEnv('OPENAI_API_KEY'),
      model,
      timeoutMs: integerEnv('PROVIDER_TIMEOUT_MS', 20000, 100, 60000),
      inputNanosPerToken: priceNanos('INPUT_USD_PER_MTOK', model === defaultModel ? '0.75' : undefined),
      outputNanosPerToken: priceNanos('OUTPUT_USD_PER_MTOK', model === defaultModel ? '4.50' : undefined),
    },
    fallback: geminiKey ? {
      apiKey: geminiKey,
      model: geminiModel,
      timeoutMs: integerEnv('GEMINI_TIMEOUT_MS', 12000, 100, 30000),
      inputNanosPerToken: priceNanos('GEMINI_INPUT_USD_PER_MTOK', geminiModel === defaultGeminiModel ? '0.30' : undefined),
      outputNanosPerToken: priceNanos('GEMINI_OUTPUT_USD_PER_MTOK', geminiModel === defaultGeminiModel ? '2.50' : undefined),
    } : undefined,
  };
}
