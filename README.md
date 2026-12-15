# RentOk LLM Gateway

A small gateway for sending AI prompts with a limited number of requests per key. The browser playground shows the answer, which model handled it, how many tokens it used, and the estimated cost.

## Try the live playground

1. Open the [Gateway Playground](https://rentok-llm-gateway-xfqd.onrender.com/).
2. Paste the reviewer key from the submission email and click **Connect**.
3. Pick a sample prompt or write your own, then click **Send request**.

The response shows the model, its input and output tokens, and the estimated cost for that request. **Key usage** updates with your total estimated spend and requests remaining.

## What happens to a request

1. The gateway checks the key and reserves one request. If the budget is used up, the call stops there.
2. OpenAI gets the prompt first. If it times out or has another temporary error, the gateway can try Gemini once using the same request slot.
3. The gateway saves the outcome and any reported usage in PostgreSQL, then returns the answer or an error. When the exact usage is unavailable, it marks the request as unknown.

The [design notes](DECISIONS.md) explain the budget rules, fallback behavior, and why replies arrive as one complete message. The [AI log](AI-LOG.md) describes how AI was used and what was verified.

## Example request

Replace `paste-reviewer-key-here` with the key from the submission email. The first command sends a prompt and the second checks the same key’s usage.

```bash
GATEWAY_URL='https://rentok-llm-gateway-xfqd.onrender.com'
GATEWAY_KEY='paste-reviewer-key-here'

curl -sS "$GATEWAY_URL/v1/chat/completions" \
  -H "Authorization: Bearer $GATEWAY_KEY" \
  -H 'Content-Type: application/json' \
  --data-binary '{"messages":[{"role":"user","content":"Explain what an LLM gateway does in one sentence."}]}'

curl -sS "$GATEWAY_URL/usage" -H "Authorization: Bearer $GATEWAY_KEY"
```

<details>
<summary>PowerShell example</summary>

Run these commands from the repository folder to use the included sample prompt.

```powershell
$env:GATEWAY_URL = 'https://rentok-llm-gateway-xfqd.onrender.com'
$env:GATEWAY_KEY = 'paste-reviewer-key-here'

curl.exe -sS "$env:GATEWAY_URL/v1/chat/completions" `
  -H "Authorization: Bearer $env:GATEWAY_KEY" `
  -H 'Content-Type: application/json' `
  --data-binary '@examples/chat.json'

curl.exe -sS "$env:GATEWAY_URL/usage" -H "Authorization: Bearer $env:GATEWAY_KEY"
```

</details>

## Run locally

You’ll need Node.js 20.19 or newer, PostgreSQL, and an OpenAI API key. Node.js 24 is used for the deployment. If you have Docker, this starts a database with the settings in `.env.example`.

```bash
docker run -d --rm --name rentok-postgres -e POSTGRES_USER=gateway -e POSTGRES_PASSWORD=gateway -e POSTGRES_DB=gateway -p 127.0.0.1:5432:5432 postgres:17
```

Copy `.env.example` to `.env` and fill in `OPENAI_API_KEY`. Add `GEMINI_API_KEY` if you want to enable Gemini fallback. If you already have a PostgreSQL instance, set `DATABASE_URL` to point to it. Once the database is ready, run these commands from the repository folder.

```bash
npm ci
npm run build
npm run db:migrate
npm run --silent key:create -- local-review 3
npm start
```

Open [localhost:3000](http://localhost:3000) and connect with the key printed by `key:create`. To use the curl example locally, set `GATEWAY_URL` to `http://localhost:3000` and use that same key.

<details>
<summary>API reference, tests, and deployment</summary>

### API reference

| Route | What it does |
| --- | --- |
| `POST /v1/chat/completions` | Accepts 1–20 text messages with `system`, `user`, or `assistant` roles. Returns one reply, the provider and model, whether fallback was used, and token and cost details. |
| `GET /usage` | Shows the key’s lifetime budget, requests used and remaining, token totals, estimated spend, and counts for fallback and unknown usage. |
| `GET /health` | Checks the database connection and lists the configured providers. |

The gateway returns `401` for a missing or invalid key, `429` when the budget runs out, `502` for a provider error, and `504` for a provider timeout. With Gemini enabled, an OpenAI timeout, connection error, or HTTP `408`, `429`, or `5xx` triggers one fallback attempt. When OpenAI usage is unknown but Gemini answers, the gateway records Gemini’s cost and counts the request under unknown usage too.

Estimates use the configured rates in USD per million tokens, including Gemini thinking tokens in its output count. Update the input and output rates when changing a model. [OpenAI pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite)

### Verification

```bash
npm test
# Set TEST_DATABASE_URL to a separate test database before running this.
npm run test:integration
```

Integration tests use a temporary schema in PostgreSQL and simulate provider responses. Use the live curl example to check a real provider response and usage report.

### Deploy to Render

1. Build the project locally, then run `npm run --silent key:generate` to create a reviewer key.
2. Create a Render Blueprint from the repository and fill in `OPENAI_API_KEY` and `REVIEWER_GATEWAY_KEY` in the secret fields. Render connects the service to its PostgreSQL database and registers the key with 20 requests on startup.
3. To enable Gemini, set `GEMINI_API_KEY` in the service’s **Environment** and redeploy. Check `/health` for the configured providers and run the example request.

The Blueprint uses free demo instances. The web service can pause when idle, and the free database expires after 30 days. [Render’s free-instance limits](https://render.com/docs/free)

</details>
