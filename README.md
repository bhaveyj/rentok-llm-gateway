# RentOk LLM Gateway

An HTTP gateway with OpenAI as the primary provider, optional Gemini fallback, per-key request caps, and persisted token and spend records. See [DECISIONS.md](DECISIONS.md) for the lifecycle and tradeoffs.

## Browser playground

Open the [deployed playground](https://rentok-llm-gateway-xfqd.onrender.com/) or `http://localhost:3000` when running locally. Connect with an issued gateway key, send a prompt, and compare the response’s token count and estimated cost with the key’s total spend and remaining budget. The page shows which provider answered and refreshes usage after each request. The key stays in memory for the current page session.

## Run locally

Use Node.js 20.19 or newer and PostgreSQL. Node.js 24 is configured for deployment. With Docker running, the following command starts a local database with the credentials in `.env.example`.

```sh
docker run -d --rm --name rentok-postgres -e POSTGRES_USER=gateway -e POSTGRES_PASSWORD=gateway -e POSTGRES_DB=gateway -p 127.0.0.1:5432:5432 postgres:17
npm ci
npm run build
```

Copy `.env.example` to `.env` and set `OPENAI_API_KEY`. Set `GEMINI_API_KEY` to enable the standby. Use the `DATABASE_URL` for your own PostgreSQL instance if you already have one. Wait for the database to accept connections before running the migration.

```sh
npm run db:migrate
npm run --silent key:create -- local-review 3
npm start
```

Keep the gateway key printed by `key:create` for the sample calls. The gateway stores its hash. Run the sample from a second terminal at the project root.

## Example request

Set `GATEWAY_URL` to `https://rentok-llm-gateway-xfqd.onrender.com` for the live demo or `http://localhost:3000` locally. Set `GATEWAY_KEY` to the issued reviewer or local key.

```sh
curl -sS "$GATEWAY_URL/v1/chat/completions" \
  -H "Authorization: Bearer $GATEWAY_KEY" \
  -H 'Content-Type: application/json' \
  --data-binary '{"messages":[{"role":"user","content":"Explain what an LLM gateway does in one sentence."}]}'

curl -sS "$GATEWAY_URL/usage" -H "Authorization: Bearer $GATEWAY_KEY"
```

In PowerShell, set `$env:GATEWAY_URL` and `$env:GATEWAY_KEY`, then run `curl.exe -sS "$env:GATEWAY_URL/v1/chat/completions" -H "Authorization: Bearer $env:GATEWAY_KEY" -H 'Content-Type: application/json' --data-binary '@examples/chat.json'`. Query `"$env:GATEWAY_URL/usage"` with the same authorization header.

| Route | Behavior |
| --- | --- |
| `POST /v1/chat/completions` | Accepts one to twenty text `messages` (`system`, `user`, `assistant`). Returns one assistant message, the model, and reported usage with estimated USD cost. |
| `GET /usage` | Returns the current key’s lifetime cap, admitted requests, tokens, recorded estimated spend, fallback count, and number of requests with some unknown usage. |
| `GET /health` | Checks database readiness and lists the configured providers. |

Status codes include `401` for invalid keys, `429` for exhausted budgets, `502` for upstream errors, and `504` for upstream timeouts. When Gemini is configured, a timeout, transport error, or upstream HTTP `408`, `429`, or `5xx` triggers one Gemini attempt. A successful response includes `provider` and `fallback_used`. The gateway charges one request slot across both attempts. The recorded spend includes the answering provider’s known usage, and an unmeasured primary attempt increases `requests_with_unknown_usage`.

Prices are in USD per million tokens. Costs use the configured standard rates, including Gemini thinking tokens in output. Update both rates for a provider when changing its model. [OpenAI model pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [Gemini model pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite)

## Verification

```sh
npm test
# Set TEST_DATABASE_URL in the environment or in .env, then run:
npm run test:integration
```

Integration tests use PostgreSQL and create and drop a unique test schema. Use a disposable development database. Provider responses are controlled in these tests. The example request against a configured instance verifies real-provider access and usage reporting.

## Deploy to Render

1. Push the project to a repo you can share with the reviewer. Run `npm run build` and then `npm run --silent key:generate` to generate the reviewer’s gateway key locally.
2. In Render, create a Blueprint from that repo. Set `OPENAI_API_KEY` and `REVIEWER_GATEWAY_KEY` in Render’s secret fields. The Blueprint uses a private database connection. The first successful migration provisions the reviewer key with 20 requests, and redeploys preserve its used count.
3. To enable Gemini, add `GEMINI_API_KEY` to the web service’s **Environment** and redeploy. `/health` lists the configured providers.
4. Once Render reports the service healthy, run the example chat and usage requests against its HTTPS URL. Reply to the assignment email with the URL, the accessible repo link, and the example request. Share the reviewer’s gateway key privately.

The Blueprint uses free demo instances. The web service can spin down while idle, and the free database expires after 30 days. See [Render’s free-instance limits](https://render.com/docs/free).
