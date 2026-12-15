import { z } from 'zod';

export const chatInput = z.strictObject({
  messages: z.array(z.strictObject({
    role: z.enum(['system', 'user', 'assistant']),
    content: z.string().min(1).max(8000),
  })).min(1).max(20),
});

export type ChatInput = z.infer<typeof chatInput>;

export const tokenCount = z.number().int().min(0).max(1_000_000);
const openAiResponse = z.object({
  model: z.string().min(1).max(200),
  choices: z.array(z.object({
    message: z.object({ content: z.string().nullable(), refusal: z.string().nullable().optional() }),
    finish_reason: z.string(),
  })).length(1),
  usage: z.object({ prompt_tokens: tokenCount, completion_tokens: tokenCount }),
});

interface ProviderFailure {
  status: 'provider_error' | 'provider_timeout';
  retryable: boolean;
}

export type ProviderResult = {
  status: 'succeeded';
  model: string;
  content: string | null;
  refusal: string | null;
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  costNanos: bigint;
} | ProviderFailure;

export interface Provider {
  name: 'openai' | 'gemini';
  model: string;
  complete(input: ChatInput): Promise<ProviderResult>;
}

export interface ProviderConfig {
  apiKey: string;
  model: string;
  timeoutMs: number;
  inputNanosPerToken: bigint;
  outputNanosPerToken: bigint;
}

export function estimateCost(config: ProviderConfig, inputTokens: number, outputTokens: number): bigint {
  return BigInt(inputTokens) * config.inputNanosPerToken + BigInt(outputTokens) * config.outputNanosPerToken;
}

export async function fetchCompletion(
  url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, request: typeof fetch,
): Promise<{ payload: unknown } | ProviderFailure> {
  const signal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await request(url, {
      method: 'POST',
      redirect: 'error',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    return { status: signal.aborted ? 'provider_timeout' : 'provider_error', retryable: true };
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    return { status: 'provider_error', retryable };
  }

  try {
    return { payload: await response.json() };
  } catch {
    return signal.aborted
      ? { status: 'provider_timeout', retryable: true }
      : { status: 'provider_error', retryable: false };
  }
}

export function formatUsd(nanos: bigint): string {
  const units = 1_000_000_000n;
  return `${nanos / units}.${String(nanos % units).padStart(9, '0')}`;
}

export function openAiProvider(config: ProviderConfig, request = fetch): Provider {
  return {
    name: 'openai',
    model: config.model,
    async complete(input) {
      const response = await fetchCompletion(
        'https://api.openai.com/v1/chat/completions',
        { authorization: `Bearer ${config.apiKey}` },
        { model: config.model, messages: input.messages, stream: false, max_completion_tokens: 512 },
        config.timeoutMs,
        request,
      );
      if ('status' in response) return response;

      const parsed = openAiResponse.safeParse(response.payload);
      const choice = parsed.success ? parsed.data.choices[0] : undefined;
      if (!parsed.success || !choice) return { status: 'provider_error', retryable: false };

      const inputTokens = parsed.data.usage.prompt_tokens;
      const outputTokens = parsed.data.usage.completion_tokens;
      return {
        status: 'succeeded',
        model: parsed.data.model,
        content: choice.message.content,
        refusal: choice.message.refusal ?? null,
        finishReason: choice.finish_reason,
        inputTokens,
        outputTokens,
        costNanos: estimateCost(config, inputTokens, outputTokens),
      };
    },
  };
}
