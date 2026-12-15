import { z } from 'zod';
import { estimateCost, fetchCompletion, tokenCount, type Provider, type ProviderConfig } from './provider.js';

const geminiResponse = z.object({
  modelVersion: z.string().min(1).max(200).optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(z.object({
      text: z.string().optional(),
      thought: z.boolean().optional(),
    })) }).optional(),
    finishReason: z.string().optional(),
  })).max(1).default([]),
  usageMetadata: z.object({
    promptTokenCount: tokenCount,
    candidatesTokenCount: tokenCount.optional(),
    thoughtsTokenCount: tokenCount.optional(),
  }),
});

export function geminiProvider(config: ProviderConfig, request = fetch): Provider {
  return {
    name: 'gemini',
    model: config.model,
    async complete(input) {
      const systemParts = input.messages.filter(({ role }) => role === 'system')
        .map(({ content }) => ({ text: content }));
      const contents = input.messages.filter(({ role }) => role !== 'system')
        .map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }] }));
      if (contents.length === 0) return { status: 'provider_error', retryable: false };

      const response = await fetchCompletion(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent`,
        { 'x-goog-api-key': config.apiKey },
        {
          contents,
          systemInstruction: systemParts.length ? { parts: systemParts } : undefined,
          generationConfig: { maxOutputTokens: 512 },
        },
        config.timeoutMs,
        request,
      );
      if ('status' in response) return response;

      const parsed = geminiResponse.safeParse(response.payload);
      if (!parsed.success) return { status: 'provider_error', retryable: false };

      const candidate = parsed.data.candidates[0];
      const blockReason = parsed.data.promptFeedback?.blockReason;
      if (!candidate && !blockReason) return { status: 'provider_error', retryable: false };

      const content = candidate?.content?.parts.filter((part) => !part.thought)
        .map((part) => part.text ?? '').join('') || null;
      const usage = parsed.data.usageMetadata;
      if (content && usage.candidatesTokenCount === undefined) {
        return { status: 'provider_error', retryable: false };
      }

      const inputTokens = usage.promptTokenCount;
      const outputTokens = (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
      return {
        status: 'succeeded',
        model: parsed.data.modelVersion ?? config.model,
        content,
        refusal: blockReason ? 'Gemini blocked the prompt.' : null,
        finishReason: candidate?.finishReason?.toLowerCase() ?? (blockReason ? 'content_filter' : 'stop'),
        inputTokens,
        outputTokens,
        costNanos: estimateCost(config, inputTokens, outputTokens),
      };
    },
  };
}
