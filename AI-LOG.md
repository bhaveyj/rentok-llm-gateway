# AI log

This is a working log from the ChatGPT/Codex session. It records the agent’s contribution and the evidence available for the candidate to review before submitting.

## Tools and roles

ChatGPT/Codex read the brief, proposed the implementation plan, wrote the first version of the gateway and tests, and drafted the documentation. The candidate confirmed OpenAI as the live provider. Codex used the OpenAI, PostgreSQL, and Render documentation to verify the provider contract, database behavior, and deployment configuration. The exact Codex model identifier was unavailable in the session.

The candidate later asked for a browser playground and chose Gemini standby when weighing it against the original single-provider policy. Codex implemented the change and added tests for routing and usage accounting across a fallback.

## An AI assumption that needed checking

Codex considered `gpt-5-mini` as a candidate after seeing references to it in existing material. Its current model page marks it shut down. Checking the official page caught that assumption before it reached the configuration. The gateway uses the `gpt-5.4-mini-2026-03-17` snapshot and the rates on its model page. [GPT-5 mini status](https://developers.openai.com/api/docs/models/gpt-5-mini), [GPT-5.4 mini model and pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini).

## Checks that make the generated code reviewable

- Key generation, hashing, and bearer parsing are confined to `src/keys.ts`. Provider credentials come from environment variables and are used in the adapter’s outbound authorization header.
- `GatewayStore.reserve()` contains the conditional budget debit and pending usage insert. The database integration test fires two concurrent requests against a key with one slot and checks the responses, provider call count, and stored usage.
- Provider tests inspect the request body and check the timeout and cost behavior with controlled responses. The documented live request provides a separate check for actual model access.

## Candidate notes to complete before submission

- Record one AI suggestion you personally overrode and why. Include the tradeoff you accepted.
- Record the review or verification you personally performed on secrets, budget admission, and provider calls.
- Describe something you learned from scratch and how you learned it. One topic to explain if it matches your experience is how a conditional PostgreSQL update handles two requests for the last slot.
