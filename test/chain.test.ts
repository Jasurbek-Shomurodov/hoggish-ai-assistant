import { generateText, Output } from 'ai';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAssistantHandler } from '../src/handler';
import { GROQ_IMAGE_MODELS, acceptsImages, anthropicProvider, contextWindowFor, customProvider, geminiProvider, groqProvider, imageProvider, modelSettings, providerChain, providerFromEnv } from '../src/providers';
import { createMemoryQuotaStore, quotaDate } from '../src/quota';
import { apiError, chatRequest, collect, dailyQuotaError, mockModel, textOf } from './helpers';

const question = { messages: [{ role: 'user', content: 'Hi' }] };

function link(name: string, models: Array<{ id: string; responses: Parameters<typeof mockModel>[1]; dailyLimit?: number }>, extra: Partial<Parameters<typeof customProvider>[0]> = {}) {
  const mocks = models.map((entry) => mockModel(entry.id, entry.responses));
  const provider = customProvider({
    name,
    models: models.map((entry, index) => ({ model: entry.id, dailyLimit: entry.dailyLimit, languageModel: mocks[index]! })),
    ...extra,
  });
  return { provider, mocks };
}

function handlerFor(provider: ReturnType<typeof providerChain>, quotaStore = createMemoryQuotaStore()) {
  return createAssistantHandler({
    authorize: () => ({}),
    provider,
    system: 'test',
    quotaStore,
    onError: () => {},
  });
}

describe('providerChain', () => {
  it('orders links by priority, then by position', () => {
    const a = link('a', [{ id: 'a1', responses: [] }]);
    const b = link('b', [{ id: 'b1', responses: [] }, { id: 'b2', responses: [] }]);
    const c = link('c', [{ id: 'c1', responses: [] }]);
    const chain = providerChain([
      { provider: a.provider, priority: 2 },
      c.provider,
      { provider: b.provider, priority: 1 },
    ]);
    expect(chain.models.map((model) => model.model)).toEqual(['b1', 'b2', 'a1', 'c1']);
    expect(chain.models.map((model) => model.provider)).toEqual(['b', 'b', 'a', 'c']);
    expect(chain.name).toBe('b+a+c');
    expect(chain.maxRetries).toBe(0);
  });

  it('skips links without a key and is unconfigured when none has one', () => {
    const free = geminiProvider({ apiKey: undefined });
    const paid = anthropicProvider({ apiKey: 'k' });
    const chain = providerChain([{ provider: free, priority: 1 }, { provider: paid, priority: 2 }]);
    expect(chain.configured).toBe(true);
    expect(chain.models.map((model) => model.provider)).toEqual(['anthropic']);
    expect(providerChain([free, anthropicProvider({ apiKey: '' })]).configured).toBe(false);
  });

  it('keeps model ids unique across links and each model keeps its provider settings', () => {
    const first = link('main', [{ id: 'shared', responses: [] }], { maxOutputTokens: 100 });
    const second = link('backup', [{ id: 'shared', responses: [] }], { maxOutputTokens: 200, cacheSystemPrompt: true });
    const chain = providerChain([first.provider, second.provider]);
    expect(chain.models.map((model) => model.model)).toEqual(['shared', 'backup/shared']);
    expect(modelSettings(chain, chain.models[0]!)).toMatchObject({ maxOutputTokens: 100, cacheSystemPrompt: undefined });
    expect(modelSettings(chain, chain.models[1]!)).toMatchObject({ maxOutputTokens: 200, cacheSystemPrompt: true });
  });

  it('answers inline from the next priority when the first link is out of daily quota', async () => {
    const free = link('free', [{ id: 'free-1', responses: [dailyQuotaError()], dailyLimit: 20 }]);
    const paid = link('paid', [{ id: 'paid-1', responses: [{ text: 'from paid' }] }]);
    const store = createMemoryQuotaStore();
    const chain = providerChain([{ provider: free.provider, priority: 1 }, { provider: paid.provider, priority: 2 }]);
    const handler = handlerFor(chain, store);

    const events = await collect(await handler.chat(chatRequest(question)));
    expect(textOf(events)).toBe('from paid');
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(free.mocks[0]!.doStreamCalls).toHaveLength(1);
    expect(paid.mocks[0]!.doStreamCalls).toHaveLength(1);

    // The free model is recorded as used up; the paid one is untracked.
    const rows = await store.load(quotaDate(new Date(), chain.quotaTimeZone));
    expect(rows).toEqual([{ model: 'free-1', requests: 0, exhausted: true }]);

    // Next request goes straight to the paid link.
    await collect(await handler.chat(chatRequest(question)));
    expect(free.mocks[0]!.doStreamCalls).toHaveLength(1);
    expect(paid.mocks[0]!.doStreamCalls).toHaveLength(2);
  });

  it('falls through on outages too, and passes each model its own settings', async () => {
    const down = link('down', [{ id: 'd1', responses: [apiError(503)] }], { providerOptions: { google: { x: 1 } } });
    const up = link('up', [{ id: 'u1', responses: [{ text: 'ok' }] }], { maxOutputTokens: 123, cacheSystemPrompt: true });
    const chain = providerChain([down.provider, up.provider]);
    const events = await collect(await handlerFor(chain).chat(chatRequest(question)));
    expect(textOf(events)).toBe('ok');
    const call = up.mocks[0]!.doStreamCalls[0]!;
    expect(call.maxOutputTokens).toBe(123);
    expect(call.providerOptions).toBeUndefined();
    expect(call.prompt[0]).toMatchObject({ role: 'system', providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } });
    expect(down.mocks[0]!.doStreamCalls[0]!.providerOptions).toEqual({ google: { x: 1 } });
  });

  it('reports quota for the tracked models only', async () => {
    const free = link('free', [{ id: 'f1', responses: [], dailyLimit: 10 }]);
    const paid = link('paid', [{ id: 'p1', responses: [] }]);
    const chain = providerChain([free.provider, paid.provider]);
    const quota = await handlerFor(chain).quota();
    expect(quota?.models.map((model) => model.model)).toEqual(['f1']);
    expect(quota?.requestsLimit).toBe(10);
  });
});

describe('providerFromEnv with a priority list', () => {
  it('builds a chain in the listed order', () => {
    const chain = providerFromEnv({ ASSISTANT_PROVIDER: 'anthropic, gemini', ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g' });
    expect(chain.name).toBe('anthropic+gemini');
    expect(chain.models[0]!.provider).toBe('anthropic');
    expect(chain.models.filter((model) => model.provider === 'gemini')).toHaveLength(7);
  });

  it('leaves out providers whose key is missing', () => {
    const chain = providerFromEnv({ ASSISTANT_PROVIDER: 'gemini,anthropic', ANTHROPIC_API_KEY: 'a' });
    expect(chain.models.every((model) => model.provider === 'anthropic')).toBe(true);
  });

  it('still returns a single provider for one name', () => {
    expect(providerFromEnv({ ASSISTANT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'a' }).name).toBe('anthropic');
    expect(providerFromEnv({ GEMINI_API_KEY: 'g' }).name).toBe('gemini');
  });
});

describe('Gemini thinking', () => {
  it('defaults every model to low thinking, by level for Gemini 3 and by budget for Gemini 2.5', () => {
    const provider = geminiProvider({ apiKey: 'k' });
    const options = (id: string) => provider.models.find((model) => model.model === id)!.providerOptions;
    expect(options('gemini-3.8-flash')).toEqual({ google: { thinkingConfig: { thinkingLevel: 'low' } } });
    expect(options('gemini-2.5-flash')).toEqual({ google: { thinkingConfig: { thinkingBudget: 1_024 } } });
  });

  it('lets the caller pick a level, keep their own thinkingConfig, or leave thinking alone', () => {
    const minimal = geminiProvider({ apiKey: 'k', models: ['gemini-2.5-flash'], thinking: 'minimal', providerOptions: { google: { safetySettings: [] } } });
    expect(minimal.models[0]!.providerOptions).toEqual({ google: { safetySettings: [], thinkingConfig: { thinkingBudget: 0 } } });

    const own = geminiProvider({ apiKey: 'k', models: ['gemini-3.8-flash'], providerOptions: { google: { thinkingConfig: { thinkingLevel: 'high' } } } });
    expect(own.models[0]!.providerOptions).toEqual({ google: { thinkingConfig: { thinkingLevel: 'high' } } });

    const off = geminiProvider({ apiKey: 'k', models: ['gemini-3.8-flash'], thinking: false });
    expect(off.models[0]!.providerOptions).toBeUndefined();
  });

  it('reaches the model call through a providerChain', () => {
    const chain = providerChain([geminiProvider({ apiKey: 'k', models: ['gemini-3.8-flash'] })]);
    expect(modelSettings(chain, chain.models[0]!).providerOptions).toEqual({ google: { thinkingConfig: { thinkingLevel: 'low' } } });
  });
});

describe('context windows', () => {
  it('knows Gemini and Claude windows and leaves unknown models alone', () => {
    expect(contextWindowFor('gemini-3.8-flash')).toBe(1_048_576);
    expect(contextWindowFor('backup/gemini-2.5-flash-lite')).toBe(1_048_576);
    expect(contextWindowFor('claude-opus-5-5')).toBe(1_000_000);
    expect(contextWindowFor('claude-haiku-4-5')).toBe(200_000);
    expect(contextWindowFor('gpt-5')).toBeUndefined();
  });

  it('attaches the window to provider models and keeps overrides', () => {
    expect(geminiProvider({ apiKey: 'k' }).models[0]?.contextWindow).toBe(1_048_576);
    expect(geminiProvider({ apiKey: 'k', models: [{ model: 'gemini-3.8-flash', contextWindow: 10 }] }).models[0]?.contextWindow).toBe(10);
    expect(anthropicProvider({ apiKey: 'k' }).models[0]?.contextWindow).toBe(1_000_000);
    const custom = customProvider({ name: 'x', models: [{ model: 'claude-haiku-4-5', languageModel: mockModel('m', []) }, { model: 'other', languageModel: mockModel('o', []) }] });
    expect(custom.models.map((entry) => entry.contextWindow)).toEqual([200_000, undefined]);
    const chain = providerChain([geminiProvider({ apiKey: 'k' }), anthropicProvider({ apiKey: 'k' })]);
    expect(chain.models.at(-1)?.contextWindow).toBe(1_000_000);
  });
});

describe('Groq', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('runs the gpt-oss chain at low reasoning effort with daily limits', () => {
    const provider = groqProvider({ apiKey: 'k' });
    expect(provider).toMatchObject({ name: 'groq', configured: true, maxRetries: 0, quotaTimeZone: 'UTC' });
    expect(provider.models.map(({ model, dailyLimit, contextWindow }) => [model, dailyLimit, contextWindow])).toEqual([
      ['openai/gpt-oss-120b', 100, 131_072],
      ['openai/gpt-oss-20b', 100, 131_072],
    ]);
    expect(provider.models[0]!.providerOptions).toEqual({ groq: { reasoningEffort: 'low' } });
    expect(groqProvider({ apiKey: undefined }).configured).toBe(false);
  });

  it('lets the caller set or drop the reasoning effort and leaves other models alone', () => {
    const own = groqProvider({ apiKey: 'k', reasoning: 'medium', providerOptions: { groq: { reasoningEffort: 'high' } } });
    expect(own.models[0]!.providerOptions).toEqual({ groq: { reasoningEffort: 'high' } });
    expect(groqProvider({ apiKey: 'k', reasoning: false }).models[0]!.providerOptions).toBeUndefined();
    expect(groqProvider({ apiKey: 'k', models: ['qwen/qwen3.8-27b'] }).models[0]!.providerOptions).toBeUndefined();
  });

  it('is picked from the environment, alone or in a list', () => {
    expect(providerFromEnv({ ASSISTANT_PROVIDER: 'groq', GROQ_API_KEY: 'q' }).name).toBe('groq');
    expect(providerFromEnv({ ASSISTANT_PROVIDER: 'groq', GROQ_API_KEY: 'q', ASSISTANT_MODEL: 'openai/gpt-oss-20b' }).models).toMatchObject([{ model: 'openai/gpt-oss-20b' }]);
    const chain = providerFromEnv({ ASSISTANT_PROVIDER: 'gemini,groq', GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' });
    expect(chain.name).toBe('gemini+groq');
    expect(chain.models.slice(-2).map((model) => model.model)).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
  });

  it('keeps its own models when ASSISTANT_MODEL names another provider\'s model', () => {
    const chain = providerFromEnv({ ASSISTANT_PROVIDER: 'gemini,groq', GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q', ASSISTANT_MODEL: 'gemini-3.8-flash' });
    expect(chain.models.map((model) => model.model)).toEqual(['gemini-3.8-flash', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
  });

  it('is left out when its key is missing and never chosen just because its key is set', () => {
    expect(providerFromEnv({ ASSISTANT_PROVIDER: 'gemini,groq', GEMINI_API_KEY: 'g' }).name).toBe('gemini');
    expect(providerFromEnv({ GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' }).name).toBe('gemini');
  });

  it('answers through the real SDK, moving past a request its first model finds too large', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      if (body.model === 'openai/gpt-oss-120b') {
        return Response.json({ error: { message: 'Request too large on tokens per minute (TPM): Limit 8000, Requested 9500', type: 'tokens', code: 'rate_limit_exceeded' } }, { status: 413 });
      }
      const chunk = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ id: 'c1', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      return new Response(`${chunk({ role: 'assistant', content: 'Salom' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const events = await collect(await handlerFor(groqProvider({ apiKey: 'k' })).chat(chatRequest(question)));
    expect(textOf(events)).toBe('Salom');
    expect(events.find((event) => event.type === 'model')).toMatchObject({ model: 'openai/gpt-oss-20b', provider: 'groq' });
    expect(bodies.map((body) => body.reasoning_effort)).toEqual(['low', 'low']);
  });

  it('moves to the next model when Groq reports a broken tool call inside the stream', async () => {
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      const { model } = JSON.parse(String(init.body)) as { model: string };
      const data = model === 'openai/gpt-oss-120b'
        ? [{ error: { message: "Failed to call a function. Please adjust your prompt. See 'failed_generation' for more details.", type: 'invalid_request_error', code: 'tool_use_failed' } }]
        : [{ id: 'c1', created: 1, model, choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }];
      return new Response(`${data.map((entry) => `data: ${JSON.stringify(entry)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const events = await collect(await handlerFor(groqProvider({ apiKey: 'k' })).chat(chatRequest(question)));
    expect(textOf(events)).toBe('ok');
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  it('keeps answering small questions after one that was too large for every model', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      calls += 1;
      const text = String(init.body);
      if (text.includes('huge')) return Response.json({ error: { message: 'Request too large on tokens per minute (TPM): Limit 8000, Requested 9500', type: 'tokens', code: 'rate_limit_exceeded' } }, { status: 413 });
      const chunk = { id: 'c1', created: 1, model: 'm', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const handler = handlerFor(groqProvider({ apiKey: 'k' }));
    const large = await collect(await handler.chat(chatRequest({ messages: [{ role: 'user', content: 'huge' }] })));
    expect(large.find((event) => event.type === 'error')).toMatchObject({ code: 'BUSY' });
    expect(calls).toBe(2);
    const small = await collect(await handler.chat(chatRequest(question)));
    expect(textOf(small)).toBe('ok');
    expect(small.find((event) => event.type === 'model')).toMatchObject({ model: 'openai/gpt-oss-120b' });
  });

  it('comes back to a model once the wait its daily limit named has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let limited = true;
      const tried: string[] = [];
      vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
        const { model } = JSON.parse(String(init.body)) as { model: string };
        tried.push(model);
        if (limited && model === 'openai/gpt-oss-120b') return Response.json({ error: { message: 'Rate limit reached on tokens per day (TPD): Limit 200000. Please try again in 5m0s.', type: 'tokens', code: 'rate_limit_exceeded' } }, { status: 429 });
        const chunk = { id: 'c1', created: 1, model, choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
      });
      const handler = handlerFor(groqProvider({ apiKey: 'k' }));
      const ask = async () => textOf(await collect(await handler.chat(chatRequest(question))));
      const start = Date.now();
      await ask();
      limited = false;
      vi.setSystemTime(start + 4 * 60_000);
      await ask();
      vi.setSystemTime(start + 6 * 60_000);
      await ask();
      expect(tried).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('models that accept images', () => {
  afterEach(() => vi.unstubAllGlobals());
  const ids = (provider: { models: Array<{ model: string }> }) => provider.models.map((entry) => entry.model);
  const both = { ASSISTANT_PROVIDER: 'gemini,groq', GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' };

  it('knows which models do', () => {
    expect(['gemini-3.5-flash-lite', 'backup/gemini-2.5-flash', 'claude-opus-5-5', 'qwen/qwen3.8-27b'].map(acceptsImages)).toEqual([true, true, true, true]);
    expect(['openai/gpt-oss-120b', 'openai/gpt-oss-20b'].map(acceptsImages)).toEqual([false, false]);
    expect(acceptsImages('llama-3.3-70b-versatile')).toBeUndefined();
  });

  it('keeps the chat chain as it was unless photos are asked for', () => {
    const chat = ids(providerFromEnv(both));
    expect(chat.slice(-2)).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
    expect(chat).not.toContain('qwen/qwen3.8-27b');
  });

  it('swaps in the Groq photo model and leaves the text-only ones out', () => {
    const photos = providerFromEnv(both, { images: true });
    expect(ids(photos)).toEqual([...ids(geminiProvider({ apiKey: 'g' })), 'qwen/qwen3.8-27b']);
    expect(photos.models.at(-1)).toMatchObject({ provider: 'groq', dailyLimit: 100, imageInput: true });
    expect(ids(providerFromEnv({ GEMINI_API_KEY: 'g' }, { images: true }))).toEqual(ids(geminiProvider({ apiKey: 'g' })));
    expect(ids(providerFromEnv({ ...both, ASSISTANT_MODEL: 'gemini-3.8-flash' }, { images: true }))).toEqual(['gemini-3.8-flash', 'qwen/qwen3.8-27b']);
  });

  it('is not configured when the chosen model reads text only or the key is missing', () => {
    expect(providerFromEnv({ ASSISTANT_PROVIDER: 'groq', GROQ_API_KEY: 'q', ASSISTANT_MODEL: 'openai/gpt-oss-20b' }, { images: true })).toMatchObject({ configured: false, models: [] });
    expect(providerFromEnv({ ASSISTANT_PROVIDER: 'groq' }, { images: true }).configured).toBe(false);
  });

  it('leaves out an unknown model unless the app says it accepts images', () => {
    const provider = groqProvider({ apiKey: 'k', models: ['new/model', { model: 'new/photo-model', imageInput: true }, { model: 'qwen/qwen3.8-27b', imageInput: false }] });
    expect(ids(imageProvider(provider))).toEqual(['new/photo-model']);
    const { imageInput: _, ...plain } = geminiProvider({ apiKey: 'g', models: ['gemini-3.8-flash'] }).models[0]!;
    expect(ids(imageProvider({ ...provider, models: [plain] }))).toEqual(['gemini-3.8-flash']);
  });

  it('sends the photo and the schema to Groq through the real SDK', async () => {
    let sent: { model: string; messages: Array<{ content: unknown }>; response_format?: { type: string } } | undefined;
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return Response.json({ id: 'c1', created: 1, model: 'qwen/qwen3.8-27b', choices: [{ index: 0, message: { role: 'assistant', content: '{"card":185000}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    });
    const [entry] = imageProvider(groqProvider({ apiKey: 'k', models: GROQ_IMAGE_MODELS })).models;
    const result = await generateText({
      model: entry!.languageModel,
      output: Output.object({ schema: z.object({ card: z.number() }) }),
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Read it' }, { type: 'file', data: new Uint8Array([255, 216, 255]), mediaType: 'image/jpeg' }] }],
    });
    expect(result.output).toEqual({ card: 185_000 });
    expect(sent).toMatchObject({ model: 'qwen/qwen3.8-27b', response_format: { type: 'json_schema' } });
    expect(JSON.stringify(sent!.messages)).toContain('data:image/jpeg;base64,/9j/');
  });
});
