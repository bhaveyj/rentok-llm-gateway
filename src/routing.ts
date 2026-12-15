import type { ChatInput, Provider, ProviderResult } from './provider.js';

export interface ProviderAttempt {
  provider: Provider['name'];
  model: string;
  status: ProviderResult['status'];
}

export async function completeWithFallback(primary: Provider, fallback: Provider | undefined, input: ChatInput) {
  // Each upstream attempt shares the gateway reservation already made by the caller.
  async function attempt(provider: Provider) {
    const result = await provider.complete(input);
    const record: ProviderAttempt = {
      provider: provider.name,
      model: result.status === 'succeeded' ? result.model : provider.model,
      status: result.status,
    };
    return { result, record };
  }

  const first = await attempt(primary);
  if (!fallback || first.result.status === 'succeeded' || !first.result.retryable) {
    return { result: first.result, provider: primary.name, attempts: [first.record] };
  }

  const second = await attempt(fallback);
  return { result: second.result, provider: fallback.name, attempts: [first.record, second.record] };
}
