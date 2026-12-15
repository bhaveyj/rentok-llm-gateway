# AI log

This is a working log from the ChatGPT/Codex session. It records the agent’s contribution and the evidence available for the candidate to review before submitting.

## Tools and roles

ChatGPT/Codex read the brief, proposed the implementation plan, wrote the first version of the gateway and tests, and drafted the documentation. The candidate confirmed OpenAI as the live provider. Codex used the OpenAI, PostgreSQL, and Render documentation to verify the provider contract, database behavior, and deployment configuration. The exact Codex model identifier was unavailable in the session.

## A suggestion the candidate overrode

Codex initially proposed a single OpenAI provider with a clear error on failure. The candidate asked for a browser playground and chose to add Gemini standby so that a temporary OpenAI failure could still produce an answer. That choice adds a second credential, increases worst-case latency, and can leave the first attempt’s spend unknown. Codex implemented the change and added tests for routing and usage accounting across a fallback.

## An AI assumption that needed checking

Codex considered `gpt-5-mini` as a candidate after seeing references to it in existing material. Its current model page marks it shut down. Checking the official page caught that assumption before it reached the configuration. The gateway uses the `gpt-5.4-mini-2026-03-17` snapshot and the rates on its model page. [GPT-5 mini status](https://developers.openai.com/api/docs/models/gpt-5-mini), [GPT-5.4 mini model and pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini).

## Checks that make the generated code reviewable

- Key generation, hashing, and bearer parsing are confined to `src/keys.ts`. Provider credentials come from environment variables and are used in the adapter’s outbound authorization header.
- `GatewayStore.reserve()` contains the conditional budget debit and pending usage insert. The database integration test fires two concurrent requests against a key with one slot and checks the responses, provider call count, and stored usage.
- Provider tests inspect the request body and check the timeout and cost behavior with controlled responses. The candidate configured the provider keys in Render and requested a live Gemini check. That check ran the deployed router against a simulated OpenAI timeout and the real Gemini API. Codex verified the response and restored the regular build command.

## Candidate notes to complete before submission

- Record the review or verification you personally performed on secrets, budget admission, and provider calls.
- Describe something you learned from scratch and how you learned it. One topic to explain if it matches your experience is how a conditional PostgreSQL update handles two requests for the last slot.
