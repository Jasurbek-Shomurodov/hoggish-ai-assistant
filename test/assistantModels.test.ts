import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAssistantHandler } from '../src/handler';
import { GEMINI_FREE_MODELS, GROQ_FREE_MODELS, anthropicProvider, assistantModels, geminiProvider, groqProvider, type AssistantModelsOptions, type EnvSource } from '../src/providers';
import { chatRequest } from './helpers';

const GEMINI_API_KEY = 'secret-gemini';
const GROQ_API_KEY = 'secret-groq';
const ANTHROPIC_API_KEY = 'secret-claude';
const ALL = { GEMINI_API_KEY, GROQ_API_KEY, ANTHROPIC_API_KEY };
const GEMINI = GEMINI_FREE_MODELS.map(({ model }) => model);
const GROQ = GROQ_FREE_MODELS.map(({ model }) => model);
const CLAUDE = ['claude-opus-5-5'];

const ids = (env: EnvSource, options: AssistantModelsOptions) => assistantModels(env, options).models.map(({ model }) => model);
/** What decides how a provider is called, without the SDK's model objects. */
const settings = ({ models, ...provider }: ReturnType<typeof assistantModels>) => ({
  ...provider,
  models: models.map(({ languageModel: _sdk, ...model }) => model),
});

const logs = ['log', 'info', 'warn', 'error', 'debug'] as const;
beforeEach(() => logs.forEach((name) => vi.spyOn(console, name).mockImplementation(() => {})));
afterEach(() => {
  // Choosing models never logs, so no key can get into a log.
  for (const name of logs) expect(console[name]).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe('assistantModels for chat', () => {
  const chat = { task: 'chat' } as const;

  it('asks free Gemini first, then Groq', () => {
    expect(ids({ GEMINI_API_KEY, GROQ_API_KEY }, chat)).toEqual([...GEMINI, ...GROQ]);
    expect(assistantModels({ GEMINI_API_KEY, GROQ_API_KEY }, chat)).toMatchObject({ name: 'gemini+groq', configured: true, maxRetries: 0, quotaTimeZone: 'America/Los_Angeles' });
  });

  it('leaves out a service whose key is missing or blank, and is then exactly the other one', () => {
    for (const missing of [undefined, '', '  ']) {
      expect(settings(assistantModels({ GEMINI_API_KEY, GROQ_API_KEY: missing }, chat))).toEqual(settings(geminiProvider({ apiKey: 'k' })));
      expect(settings(assistantModels({ GEMINI_API_KEY: missing, GROQ_API_KEY }, chat))).toEqual(settings(groqProvider({ apiKey: 'k' })));
      expect(assistantModels({ ANTHROPIC_API_KEY: missing }, chat).configured).toBe(false);
    }
  });

  it('uses Claude only when its key is the only one', () => {
    expect(settings(assistantModels({ ANTHROPIC_API_KEY }, chat))).toEqual(settings(anthropicProvider({ apiKey: 'k' })));
    expect(ids(ALL, chat)).toEqual([...GEMINI, ...GROQ]);
    expect(ids({ GEMINI_API_KEY, ANTHROPIC_API_KEY }, chat)).toEqual(GEMINI);
    expect(ids({ GROQ_API_KEY, ANTHROPIC_API_KEY }, chat)).toEqual(GROQ);
  });

  it('puts Claude last when the app allows paid models', () => {
    expect(ids(ALL, { ...chat, paid: true })).toEqual([...GEMINI, ...GROQ, ...CLAUDE]);
    expect(ids({ GROQ_API_KEY, ANTHROPIC_API_KEY }, { ...chat, paid: true })).toEqual([...GROQ, ...CLAUDE]);
    expect(ids({ GEMINI_API_KEY }, { ...chat, paid: true })).toEqual(GEMINI);
    const [claude] = assistantModels(ALL, { ...chat, paid: true }).models.slice(-1);
    expect(claude).toMatchObject({ provider: 'anthropic', maxOutputTokens: 16_000, cacheSystemPrompt: true });
  });
});

describe('assistantModels for photos', () => {
  const photos = { task: 'photos' } as const;

  it('never uses Groq, whatever keys are set', () => {
    expect(settings(assistantModels({ GEMINI_API_KEY, GROQ_API_KEY }, photos))).toEqual(settings(geminiProvider({ apiKey: 'k' })));
    expect(assistantModels({ GROQ_API_KEY }, photos)).toMatchObject({ configured: false, models: [] });
    expect(ids(ALL, { ...photos, paid: true })).toEqual([...GEMINI, ...CLAUDE]);
  });

  it('has only models that accept images', () => {
    expect(assistantModels(ALL, { ...photos, paid: true }).models.every(({ imageInput }) => imageInput === true)).toBe(true);
  });

  it('uses Claude alone only when its key is the only one, also if the other key cannot read photos', () => {
    expect(ids({ ANTHROPIC_API_KEY }, photos)).toEqual(CLAUDE);
    expect(assistantModels({ GROQ_API_KEY, ANTHROPIC_API_KEY }, photos).configured).toBe(false);
    expect(settings(assistantModels({ GROQ_API_KEY, ANTHROPIC_API_KEY }, { ...photos, paid: true }))).toEqual(settings(anthropicProvider({ apiKey: 'k' })));
  });
});

describe('assistantModels', () => {
  it('ignores the old settings', () => {
    const old = { ASSISTANT_PROVIDER: 'anthropic', ASSISTANT_MODEL: 'gpt-5', ASSISTANT_ALLOW_GROQ: 'false', ASSISTANT_ALLOW_FREE_GEMINI: 'false' };
    for (const task of ['chat', 'photos'] as const) {
      expect(settings(assistantModels({ ...ALL, ...old }, { task }))).toEqual(settings(assistantModels(ALL, { task })));
    }
  });

  it('is not configured without a key, and the handler says so', async () => {
    for (const task of ['chat', 'photos'] as const) {
      expect(assistantModels({}, { task, paid: true })).toMatchObject({ configured: false, models: [] });
    }
    const handler = createAssistantHandler({ authorize: () => ({}), provider: assistantModels({}, { task: 'chat' }), system: 'test' });
    const response = await handler.chat(chatRequest({ messages: [{ role: 'user', content: 'Hi' }] }));
    expect(await response.json()).toEqual({ error: 'NOT_CONFIGURED' });
  });

  it('refuses a task it does not know instead of guessing', () => {
    expect(() => assistantModels(ALL, { task: 'photo' as never })).toThrow(TypeError);
  });
});
