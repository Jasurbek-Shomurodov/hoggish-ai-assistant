# Changelog

## 0.7.0

The library chooses the models; an app holds only its API keys.

- `assistantModels(env, { task: 'chat' | 'photos', paid? })` reads `GEMINI_API_KEY`, `GROQ_API_KEY` and
  `ANTHROPIC_API_KEY` and nothing else, so no `ASSISTANT_PROVIDER` or `ASSISTANT_MODEL`. Chat is free
  Gemini, then Groq; a missing key leaves that service out.
- Claude costs money: it answers only when its key is the only one, or last with `paid: true`.
- Photos use only models that accept images, and never Groq for now (`GROQ_READS_PHOTOS` in
  `src/providers.ts`).
- `providerFromEnv` is unchanged.

## 0.6.0

Choosing models that can read photos.

- Every model says whether it accepts images (`imageInput`, filled in from `acceptsImages(model)`): Gemini,
  Claude and Groq's `qwen/qwen3.8-27b` do, Groq's `gpt-oss` models do not.
- `providerFromEnv(env, { images: true })` gives only models that accept images, with
  `GROQ_IMAGE_MODELS` (`qwen/qwen3.8-27b`, a Groq preview model) for Groq. `imageProvider(provider)`
  filters any other provider the same way.
- Without `images` nothing changes: Groq's chat chain stays the two `gpt-oss` models.

## 0.5.0

Groq as a provider.

- `groqProvider({ apiKey })` answers with Groq's production chat models: `openai/gpt-oss-120b`, then
  `openai/gpt-oss-20b` (`GROQ_FREE_MODELS`, 100 requests a day each). Reasoning effort defaults to
  `'low'` (`reasoning` option; `false` leaves Groq's default). New dependency: `@ai-sdk/groq`; a Deno
  import map needs it too.
- `providerFromEnv` reads `GROQ_API_KEY` and accepts `groq` in `ASSISTANT_PROVIDER`, alone or in a
  priority list such as `gemini,groq`. Apps that do not name `groq` behave as before. In a list
  `ASSISTANT_MODEL` does not apply to Groq.
- The chain moves on when a model's tokens-per-minute allowance is smaller than the request (Groq's
  413) and when Groq rejects a tool call its model wrote badly. Both used to end the answer with an
  error. Neither puts the model in a cooldown, so other questions still reach it.
- A 429 that says "try again in 7m12s" (Groq's wording) skips the model for that long, also when the
  limit is a daily one, instead of for a minute or until the quota day resets.

## 0.4.0

Latency fixes for the free Gemini chain.

- Gemini models default to `thinking: 'low'` (`geminiProvider` option; `'minimal' | 'low' |
  'medium' | 'high' | false`). Thinking was on in full for every call, including the rounds that
  only pick a tool, which cost seconds of silence per round. Gemini 3 models get a `thinkingLevel`,
  Gemini 2.5 models the matching `thinkingBudget`; a `thinkingConfig` in `providerOptions.google`
  still wins. `geminiThinkingOptions` and `DEFAULT_GEMINI_THINKING` are exported.
- A model rejected for its daily quota now stays skipped on this server instance until the quota
  day resets (it was retried after 60 seconds, so every request on a warm instance paid for a
  failing call to each used-up model, and every request without a quota store did too).
  `Cooldowns.set` takes an optional end time and never shortens an existing cooldown.
- New `firstTokenTimeoutMs` handler option (default 30 000; 0 disables): a model call that
  produces nothing in that time is abandoned with a `ModelTimeoutError`, the model gets a
  60-second cooldown and the next model is tried. Once a model has started responding there is
  no limit. Previously a hung connection waited until the platform killed the request.
- The chat handler reads the quota store in parallel with the app's `system`, `context` and
  `tools` callbacks instead of after them, and the usage endpoint reads it once instead of twice.

## 0.3.1

- `useAssistantChat` keeps the previous `quota` and `model` while the usage endpoint reloads for a
  new `context` (for example a language switch), so a badge built from them no longer disappears
  and reappears. Only the newest usage request updates state; a failed request still clears them.

## 0.3.0

- Show which model is answering: the stream sends a `model` event when a model accepts a call
  (`{ model, provider?, contextWindow? }`) and a `usage` event with the provider's token counts
  when the call finishes. The usage endpoint now answers `{ provider, model, quota }`, where
  `model` is the model the next question would go to.
- Context-window status in the browser: `useAssistantChat` returns `model` (the model in use) and
  `context` (`contextWindow`, `usedTokens`, `tokensLeft`, `usedShare`, `messagesLeft`); each
  assistant message carries the `model` that produced it. `contextStatus` and `estimateTokens` are
  exported for custom clients.
- Models carry a `contextWindow`, defaulted from `contextWindowFor(modelId)` (Gemini 1 048 576;
  Claude 4.6+ and Claude 5 families 1 000 000; earlier Claude 200 000) and overridable per model.

## 0.2.0

- Add `providerChain`: join several providers, each with its own API key, into one fallback chain
  ranked by `priority`. When a model's daily quota is used up, or it is rate limited or down, the
  next model answers inline, even across providers. Unconfigured links are skipped; duplicate
  model ids are prefixed with the link name.
- `ASSISTANT_PROVIDER` accepts a comma-separated priority list (`gemini,anthropic`), which makes
  `providerFromEnv` build such a chain.
- A `ChainModel` can carry its own `maxOutputTokens`, `providerOptions` and `cacheSystemPrompt`;
  `modelSettings` resolves them with the provider's values as defaults.

## 0.1.1

- Fix a privacy leak: when a model call failed (for example a 503 that moved the turn to the next
  model in the chain), the AI SDK's default `streamText` error logger printed the whole
  `APICallError`, whose `requestBodyValues` contain the system prompt, user messages and tool
  results. The library now passes its own `onError`. Errors are still handled and reported through
  the handler's `onError`, which logs only stage, provider, tool, status and error name.
- Add a test that fails if prompt or tool-result text reaches `console` or `process.emitWarning`.

## 0.1.0

- First release: fallback chain, quota tracking, Web Request/Response handler with tool loop and
  NDJSON events, confirm-before-action tools, `useAssistantChat`, Markdown and Excel helpers.
