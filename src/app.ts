import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import { bearerHash } from './keys.js';
import { chatInput, formatUsd, type Provider } from './provider.js';
import { completeWithFallback } from './routing.js';
import type { GatewayStore } from './store.js';

type Store = Pick<GatewayStore, 'ready' | 'reserve' | 'finish' | 'summary'>;

const dashboard = fileURLToPath(new URL('../public/index.html', import.meta.url));
const dashboardAssets = fileURLToPath(new URL('../public/assets/', import.meta.url));

function sendError(response: Response, status: number, code: string, message: string): void {
  response.status(status).json({ error: { code, message } });
}

function unauthorized(response: Response): void {
  response.set('WWW-Authenticate', 'Bearer');
  sendError(response, 401, 'invalid_key', 'A valid gateway bearer key is required.');
}

function keyFrom(request: Request, response: Response): string | null {
  const keyHash = bearerHash(request.get('authorization'));
  if (!keyHash) unauthorized(response);
  return keyHash;
}

export function createApp(store: Store, provider: Provider, fallback?: Provider) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/', (_request, response) => {
    response.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    response.sendFile(dashboard);
  });
  app.use('/assets', express.static(dashboardAssets));

  app.get('/health', async (_request, response) => {
    await store.ready();
    response.json({ status: 'ok', providers: fallback ? [provider.name, fallback.name] : [provider.name] });
  });

  app.get('/usage', async (request, response) => {
    const keyHash = keyFrom(request, response);
    if (!keyHash) return;

    const usage = await store.summary(keyHash);
    if (!usage) return unauthorized(response);

    response.json({
      key_id: usage.key_id,
      request_limit: usage.request_limit,
      requests_used: usage.requests_used,
      requests_remaining: usage.request_limit - usage.requests_used,
      input_tokens: Number(usage.input_tokens),
      output_tokens: Number(usage.output_tokens),
      recorded_estimated_spend_usd: formatUsd(BigInt(usage.recorded_spend_nanos)),
      requests_with_unknown_usage: usage.requests_with_unknown_usage,
      fallback_requests: usage.fallback_requests,
    });
  });

  app.post('/v1/chat/completions', express.json({ limit: '32kb', inflate: false }), async (request, response) => {
    const keyHash = keyFrom(request, response);
    if (!keyHash) return;

    const input = chatInput.safeParse(request.body);
    if (!input.success) {
      return sendError(response, 400, 'invalid_request', 'Send a JSON messages array with 1–20 text messages.');
    }

    const requestId = randomUUID();
    response.set('X-Request-Id', requestId);
    const reservation = await store.reserve(keyHash, requestId, provider.model);
    if (reservation === 'invalid_key') return unauthorized(response);
    if (reservation === 'budget_exhausted') {
      return sendError(response, 429, 'budget_exhausted', 'This gateway key has used all of its request budget.');
    }

    const completion = await completeWithFallback(provider, fallback, input.data);
    const { result, attempts } = completion;
    await store.finish(requestId, result, attempts);

    if (result.status !== 'succeeded') {
      const timedOut = result.status === 'provider_timeout';
      return sendError(response, timedOut ? 504 : 502, result.status, timedOut
        ? 'The upstream model did not respond in time.'
        : 'The upstream model could not complete the request.');
    }

    response.json({
      id: requestId,
      provider: completion.provider,
      fallback_used: attempts.length > 1,
      model: result.model,
      message: { role: 'assistant', content: result.content, refusal: result.refusal },
      finish_reason: result.finishReason,
      usage: {
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
        estimated_cost_usd: formatUsd(result.costNanos),
      },
    });
  });

  app.use((_request, response) => sendError(response, 404, 'not_found', 'This route does not exist.'));

  const handleError: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) return next(error);
    if (error.type === 'entity.parse.failed') {
      return sendError(response, 400, 'invalid_json', 'Send valid JSON.');
    }
    if (error.type === 'entity.too.large') {
      return sendError(response, 413, 'payload_too_large', 'The maximum request size is 32 KiB.');
    }
    if (error.status === 415) {
      return sendError(response, 415, 'unsupported_encoding', 'Send uncompressed JSON encoded in UTF-8.');
    }

    console.error('Gateway request failed.', { requestId: response.get('X-Request-Id') });
    sendError(response, 503, 'gateway_unavailable', 'The gateway could not process the request.');
  };
  app.use(handleError);

  return app;
}
