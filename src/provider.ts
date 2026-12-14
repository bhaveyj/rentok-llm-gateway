import { z } from 'zod';

export const chatInput = z.strictObject({
  messages: z.array(z.strictObject({
    role: z.enum(['system', 'user', 'assistant']),
    content: z.string().min(1).max(8000),
  })).min(1).max(20),
});

type ChatInput = z.infer<typeof chatInput>;

const tokenCount = z.number().int().min(0).max(1_000_000);
const openAiResponse = z.object({
  model: z.string().min(1).max(200),
  choices: z.array(z.object({
    message: z.object({ content: z.string().nullable(), refusal: z.string().nullable().optional() }),
    finish_reason: z.string(),
  })).length(1),
  usage: z.object({ prompt_tokens: tokenCount, completion_tokens: tokenCount }),
});

export type ProviderResult = {
  status: 'succeeded';
  model: string;
  content: string | null;
  refusal: string | null;
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  costNanos: bigint;
} | { status: 'provider_error' | 'provider_timeout' };

export interface Provider {
  model: string;
  complete(input: ChatInput): Promise<ProviderResult>;
}

interface OpenAiConfig {
  apiKey: string;
  model: string;
  timeoutMs: number;
  inputNanosPerToken: bigint;
  outputNanosPerToken: bigint;
}

export function formatUsd(nanos: bigint): string {
  const units = 1_000_000_000n;
  return `${nanos / units}.${String(nanos % units).padStart(9, '0')}`;
}

export function openAiProvider(config: OpenAiConfig, request = fetch): Provider {
  return {
    model: config.model,
    async complete(input) {
      const signal = AbortSignal.timeout(config.timeoutMs);
      try {
        const response = await request('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          redirect: 'error',
          headers: {
            authorization: `Bearer ${config.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: config.model,
            messages: input.messages,
            stream: false,
            max_completion_tokens: 512,
          }),
          signal,
        });

        if (!response.ok) {
          await response.body?.cancel();
          return { status: 'provider_error' };
        }

        const parsed = openAiResponse.safeParse(await response.json());
        const choice = parsed.success ? parsed.data.choices[0] : undefined;
        if (!parsed.success || !choice) return { status: 'provider_error' };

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
          costNanos: BigInt(inputTokens) * config.inputNanosPerToken + BigInt(outputTokens) * config.outputNanosPerToken,
        };
      } catch {
        return { status: signal.aborted ? 'provider_timeout' : 'provider_error' };
      }
    },
  };
}
