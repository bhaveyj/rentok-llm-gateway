# Decisions

## What this gateway does

This HTTP service accepts a text chat request and forwards it to a configured OpenAI model. A gateway-issued bearer key carries a lifetime request cap. PostgreSQL records each admitted request and the reported tokens and estimated USD cost when available. Callers can inspect their own totals through `/usage`.

## Request lifecycle

1. The caller sends text messages and a gateway bearer key to `/v1/chat/completions`.
2. The gateway validates the payload and hashes the bearer key. In one committed PostgreSQL statement, it finds the key, increments its counter if there is capacity, and creates a pending record. An invalid key gets `401`. An exhausted key gets `429`.
3. The gateway calls OpenAI with its server-side credential, the configured model, a completion token cap, and a timeout.
4. The gateway completes the usage record with the outcome, timestamps, and known token counts and estimated cost. It then sends the JSON answer or a clear upstream failure. A caller can use the same bearer key to retrieve aggregate totals.

## Five choices and tradeoffs

| Choice | Alternatives considered | Tradeoff |
| --- | --- | --- |
| Request-count cap | Token or dollar cap | The request count is available at admission time. Requests with different lengths use the same slot, so the cap gives a predictable number of attempts and variable spend. Payload and completion limits constrain individual calls. |
| PostgreSQL with a conditional update and usage insert | In-memory counter, or reading the counter and updating it separately | PostgreSQL coordinates concurrent process instances and keeps data across restarts. The service depends on database availability for admission and reporting. |
| Non-streaming with a small text-only schema | Stream tokens or mirror the full provider schema | A completed response carries the usage needed to finish accounting synchronously. Callers must wait for the whole answer, and compatibility is limited to the documented subset. |
| Synchronous usage finalization | Log asynchronously to a queue | A successful API response has a corresponding durable usage record. If finishing the record fails after OpenAI responds, the caller receives `503`. The already-placed reservation can remain pending. |
| One provider attempt with a timeout | Retry or route to another provider | One attempt limits wait time and avoids making another potentially billable call after an ambiguous timeout. Provider availability directly affects the gateway. Provider failures produce `502`, and timeout produces `504`. |

## Why the gateway owns the budget

The gateway owns the provider credential and controls when the provider is called. Each client sees its own traffic, so two clients sharing a key could both think they have the last request available. Enforcing the cap at the point that can authorize the billable action gives every caller the same budget and one place to audit it.

## Two requests and one remaining slot

PostgreSQL serializes updates of the same row. Under Read Committed, the waiting update rechecks `requests_used < request_limit` against the updated row. The first admitted request commits its increment and pending record together. When the second reaches the new counter value, its update affects zero rows, so it receives `429` before the provider is called. See the [PostgreSQL transaction isolation reference](https://www.postgresql.org/docs/17/transaction-iso.html).

## Cost estimate and uncertainty

The estimate applies configured input and output rates to the provider-reported counts. The gateway stores integer billionths of a USD so small costs can be added consistently. It charges the standard input rate for its estimate, including cached input tokens. A timeout, failed attempt, or interrupted final write can leave usage unknown, even if the provider ultimately bills the account. `/usage` exposes the number of such records alongside the known subtotal.

The decision I would revisit first is charging a request slot for an upstream failure. Counting an admission protects a capped key from repeatedly triggering potentially billable attempts. A caller also loses a slot when OpenAI fails before doing useful work. A future policy could credit failures the provider can confirm were never processed and keep ambiguous outcomes charged.

## Deliberate scope cuts and one more week

The weekend scope uses one model, one response format, and a CLI for key provisioning. A UI, semantic caching, streaming, multi-provider routing, and a billing-grade dollar cap each add work beyond the core request lifecycle. The schema and application were written for this exercise from common Express and PostgreSQL patterns.

A database outage blocks new calls. A process crash between admission and finalization can leave a pending request and a consumed slot. With another week I would prioritize alerting and reconciliation for old pending records, record upstream request IDs for support, and add key revocation and rotation. I would consider a spend cap only after validating token estimates and the reconciliation path.
