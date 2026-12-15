# Decisions

## What this gateway does

This HTTP service sends text chats to OpenAI and can try Gemini after a transient OpenAI failure. A gateway-issued bearer key carries a lifetime request cap. PostgreSQL records each admitted request, provider attempts, and known tokens and estimated USD cost. Callers can inspect their totals through `/usage` or try a request in the browser playground.

## Request lifecycle

1. The caller sends text messages and a gateway bearer key to `/v1/chat/completions`.
2. The gateway validates the payload and hashes the bearer key. In one committed PostgreSQL statement, it finds the key, increments its counter if there is capacity, and creates a pending record. An invalid key gets `401`. An exhausted key gets `429`.
3. The gateway calls OpenAI first. If Gemini is configured, it makes one standby attempt after an upstream timeout, connection failure, or HTTP `408`, `429`, or `5xx`. Both attempts use the same budget slot.
4. The gateway completes the usage record with the outcome, attempt metadata, timestamps, and known token counts and estimated cost. It then sends the answer or a clear upstream failure. A caller can use the same bearer key to retrieve aggregate totals.

## Five choices and tradeoffs

| Choice | Alternatives considered | Tradeoff |
| --- | --- | --- |
| Request-count cap | Token or dollar cap | The request count is available at admission time. Requests with different lengths use the same slot, so the cap gives a predictable number of attempts and variable spend. Payload and completion limits constrain individual calls. |
| PostgreSQL with a conditional update and usage insert | In-memory counter, or reading the counter and updating it separately | PostgreSQL coordinates concurrent process instances and keeps data across restarts. The service depends on database availability for admission and reporting. |
| Non-streaming with a small text-only schema | Stream tokens or mirror the full provider schema | A completed response carries the usage needed to finish accounting synchronously. Callers must wait for the whole answer, and compatibility is limited to the documented subset. |
| Synchronous usage finalization | Log asynchronously to a queue | A successful API response has a corresponding durable usage record. If finishing the record fails after a provider responds, the caller receives `503`. The already-placed reservation can remain pending. |
| One attempt per provider, with conditional Gemini standby | Fail fast or retry the same provider | A second provider can answer during an OpenAI disruption. An ambiguous primary attempt may still be billed, and fallback increases worst-case latency. Terminal upstream errors surface as `502`, and a final timeout produces `504`. |

## Why chat responses are non-streaming

The gateway waits for the complete provider response, validates the token counts, and records them with the estimated cost before sending a successful JSON response. Waiting also lets the gateway switch to Gemini on an eligible OpenAI failure before the caller sees any text.

Streaming would let the caller see the first text sooner. It would also require handling partial answers, interruptions, and missing final usage. Once text reaches the caller, a fallback needs an explicit way to identify which parts came from which provider or restart the answer. For this take-home I accepted the wait for a full answer so the request has one clear response and one accounting record. [OpenAI streaming and usage options](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/)

## Why the gateway owns the budget

The gateway owns the provider credential and controls when the provider is called. Each client sees its own traffic, so two clients sharing a key could both think they have the last request available. Enforcing the cap at the point that can authorize the billable action gives every caller the same budget and one place to audit it.

## Two requests and one remaining slot

PostgreSQL serializes updates of the same row. Under Read Committed, the waiting update rechecks `requests_used < request_limit` against the updated row. The first admitted request commits its increment and pending record together. When the second reaches the new counter value, its update affects zero rows, so it receives `429` before the provider is called. See the [PostgreSQL transaction isolation reference](https://www.postgresql.org/docs/17/transaction-iso.html).

## Cost estimate and uncertainty

The estimate applies the answering provider’s configured rates to its reported counts. Gemini output includes reported thinking tokens. The gateway stores integer billionths of a USD so small costs can be added consistently. This estimate uses standard input rates even for cached tokens. A fallback can have a known Gemini cost and an unknown OpenAI cost, so `/usage` includes the known cost and also counts the request as having some unknown usage. An interrupted final write can leave a pending record.

The decision I would revisit first is charging a request slot for an upstream failure. Counting an admission protects a capped key from repeatedly triggering potentially billable attempts. A caller also loses a slot when OpenAI fails before doing useful work. A future policy could credit failures the provider can confirm were never processed and keep ambiguous outcomes charged.

## Deliberate scope cuts and one more week

The gateway uses a single text response format, a small same-origin playground, and a CLI for key provisioning. Streaming, semantic caching, request-by-request model selection, and a billing-grade dollar cap were left out. The browser keeps the gateway key in memory for the page session and calls the same HTTP endpoints as curl. The schema and application were written for this exercise from common Express and PostgreSQL patterns.

A database outage blocks new calls. A process crash between admission and finalization can leave a pending request and a consumed slot. With another week I would prioritize alerting and reconciliation for old pending records, record upstream request IDs for support, and add key revocation and rotation. I would consider a spend cap only after validating token estimates and the reconciliation path.
