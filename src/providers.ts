import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import type { LanguageModel } from 'ai';
import { PACIFIC_TIME_ZONE, type QuotaModel } from './quota';

/** Provider-specific call options, keyed by provider (`google`, `anthropic`, …). */
export type ProviderOptions = Record<string, Record<string, unknown>>;

/** Call settings that a model in a chain may override from its provider. */
export interface ModelSettings {
  maxOutputTokens?: number;
  providerOptions?: ProviderOptions;
  /** Mark the stable system prompt cacheable (Anthropic prompt caching). */
  cacheSystemPrompt?: boolean;
}

/** One model in a fallback chain. */
export interface ChainModel extends QuotaModel, ModelSettings {
  /** Stable id used for quota rows and cooldowns, normally the model id. */
  model: string;
  languageModel: LanguageModel;
  /** Name of the provider this model came from, set by `providerChain`. */
  provider?: string;
  /**
   * Context window in tokens. Defaults to `contextWindowFor(model)`; the
   * browser uses it to estimate how many more messages fit.
   */
  contextWindow?: number;
  /**
   * Whether the model accepts images. Defaults to `acceptsImages(model)`;
   * undefined means unknown, which `imageProvider` treats as no.
   */
  imageInput?: boolean;
}

/**
 * Known context windows (tokens) by model id prefix. Longest prefix wins.
 * Gemini models take 1 048 576 tokens; the Claude 4.6+ and Claude 5 families
 * 1 000 000; earlier Claude models 200 000. Groq's chat models take 131 072.
 */
export const CONTEXT_WINDOWS: ReadonlyArray<readonly [prefix: string, tokens: number]> = [
  ['gemini-', 1_048_576],
  ['claude-haiku-4-5', 200_000],
  ['claude-sonnet-4-5', 200_000],
  ['claude-opus-4-5', 200_000],
  ['claude-opus-4-1', 200_000],
  ['claude-3', 200_000],
  ['claude-', 1_000_000],
  ['gpt-oss-', 131_072],
  ['qwen3.8-27b', 131_072],
];

/** Whether models accept images, by model id prefix. */
const IMAGE_INPUT: ReadonlyArray<readonly [prefix: string, images: boolean]> = [
  ['gemini-', true],
  ['claude-', true],
  ['gpt-oss-', false],
  ['qwen3.8-27b', true],
];

/** The value of the longest prefix that the model id starts with, ignoring a `name/` prefix of the id. */
function byPrefix<T>(table: ReadonlyArray<readonly [prefix: string, value: T]>, model: string): T | undefined {
  const id = model.slice(model.lastIndexOf('/') + 1);
  let best: readonly [string, T] | undefined;
  for (const entry of table) {
    if (id.startsWith(entry[0]) && (!best || entry[0].length > best[0].length)) best = entry;
  }
  return best?.[1];
}

/** Context window for a model id, ignoring a `name/` prefix; undefined when unknown. */
export function contextWindowFor(model: string): number | undefined {
  return byPrefix(CONTEXT_WINDOWS, model);
}

/** Whether a model id accepts images, ignoring a `name/` prefix; undefined when unknown. */
export function acceptsImages(model: string): boolean | undefined {
  return byPrefix(IMAGE_INPUT, model);
}

/**
 * A configured provider: an ordered model chain (strongest first) plus call
 * settings. Build one with `geminiProvider`, `anthropicProvider`,
 * `groqProvider` or `customProvider`, or let `assistantModels` choose from the keys an app has.
 */
export interface AssistantProvider extends ModelSettings {
  name: string;
  /** False when the server-side API key is missing. */
  configured: boolean;
  models: ChainModel[];
  /** Time zone whose midnight resets the daily limits. */
  quotaTimeZone: string;
  /** AI SDK retries per model. Chains default to 0 so fallback is immediate. */
  maxRetries: number;
}

/** Effective call settings for one model: its own, else its provider's. */
export function modelSettings(provider: AssistantProvider, model: ChainModel): ModelSettings {
  return {
    maxOutputTokens: model.maxOutputTokens ?? provider.maxOutputTokens,
    providerOptions: model.providerOptions ?? provider.providerOptions,
    cacheSystemPrompt: model.cacheSystemPrompt ?? provider.cacheSystemPrompt,
  };
}

export type ModelInput = string | (QuotaModel & { contextWindow?: number; imageInput?: boolean });

/**
 * Free-tier Gemini models, strongest first, with their requests-per-day
 * limits. Each model has its own quota, so the chain walks down as they run out.
 */
export const GEMINI_FREE_MODELS: readonly Required<QuotaModel>[] = [
  { model: 'gemini-3.8-flash', dailyLimit: 20 },
  { model: 'gemini-3.7-flash', dailyLimit: 20 },
  { model: 'gemini-3.6-flash', dailyLimit: 20 },
  { model: 'gemini-3.5-flash-lite', dailyLimit: 500 },
  { model: 'gemini-3.1-flash-lite', dailyLimit: 500 },
  { model: 'gemini-2.5-flash', dailyLimit: 20 },
  { model: 'gemini-2.5-flash-lite', dailyLimit: 20 },
];

export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';

function normalizeModels(models: readonly ModelInput[]): Array<Exclude<ModelInput, string>> {
  return models.map((entry) => (typeof entry === 'string' ? { model: entry } : { ...entry }));
}

/** Fills in what is known about a model from its id; the caller's own values win. */
function withModelFacts<T extends { model: string; contextWindow?: number; imageInput?: boolean }>(entry: T): T {
  const contextWindow = entry.contextWindow ?? contextWindowFor(entry.model);
  const imageInput = entry.imageInput ?? acceptsImages(entry.model);
  return { ...entry, ...(contextWindow ? { contextWindow } : {}), ...(imageInput === undefined ? {} : { imageInput }) };
}

/** How much a Gemini model may think before answering. `'minimal'` turns thinking off where the model allows it. */
export type GeminiThinking = 'minimal' | 'low' | 'medium' | 'high';

/** Default thinking effort for Gemini: enough for tool choice, without seconds of silence. */
export const DEFAULT_GEMINI_THINKING: GeminiThinking = 'low';

/** Thinking budgets (tokens) for Gemini 2.5 models, which take a budget rather than a level. */
const GEMINI_THINKING_BUDGETS: Record<GeminiThinking, number> = { minimal: 0, low: 1_024, medium: 8_192, high: 24_576 };

/**
 * Provider options that set a Gemini model's thinking effort. Gemini 3 models
 * take a level; Gemini 2.5 models take a token budget. Thinking is on by
 * default and runs before every call, including the ones that only pick a
 * tool, so a low setting removes several seconds from each round.
 */
export function geminiThinkingOptions(model: string, thinking: GeminiThinking): ProviderOptions {
  const id = model.slice(model.lastIndexOf('/') + 1);
  const thinkingConfig = id.startsWith('gemini-2.') ? { thinkingBudget: GEMINI_THINKING_BUDGETS[thinking] } : { thinkingLevel: thinking };
  return { google: { thinkingConfig } };
}

function withGeminiThinking(model: string, thinking: GeminiThinking | false, options: ProviderOptions | undefined): ProviderOptions | undefined {
  if (thinking === false) return options;
  const defaults = geminiThinkingOptions(model, thinking);
  // The caller's own thinkingConfig wins.
  return { ...options, google: { ...defaults.google, ...options?.google } };
}

export interface GeminiProviderOptions {
  apiKey: string | undefined;
  /**
   * Model chain, strongest first. Defaults to the free chain with daily limits.
   * For a paid tier pass plain model ids (no `dailyLimit`) to turn quota tracking off.
   */
  models?: readonly ModelInput[];
  baseURL?: string;
  quotaTimeZone?: string;
  maxRetries?: number;
  maxOutputTokens?: number;
  providerOptions?: ProviderOptions;
  /**
   * Thinking effort for every model in the chain. Default `'low'`; `false`
   * leaves Google's default (full thinking) in place. A `thinkingConfig` in
   * `providerOptions.google` overrides this.
   */
  thinking?: GeminiThinking | false;
}

export function geminiProvider(options: GeminiProviderOptions): AssistantProvider {
  const google = createGoogleGenerativeAI({ apiKey: options.apiKey ?? '', baseURL: options.baseURL });
  const models = normalizeModels(options.models ?? GEMINI_FREE_MODELS);
  const thinking = options.thinking ?? DEFAULT_GEMINI_THINKING;
  return {
    name: 'gemini',
    configured: Boolean(options.apiKey),
    models: models.map((entry) => withModelFacts({
      ...entry,
      languageModel: google(entry.model),
      providerOptions: withGeminiThinking(entry.model, thinking, options.providerOptions),
    })),
    quotaTimeZone: options.quotaTimeZone ?? PACIFIC_TIME_ZONE,
    maxRetries: options.maxRetries ?? (models.length > 1 ? 0 : 2),
    maxOutputTokens: options.maxOutputTokens,
    providerOptions: options.providerOptions,
  };
}

export interface AnthropicProviderOptions {
  apiKey: string | undefined;
  /** Defaults to `claude-opus-5-5`. */
  model?: string;
  /** Tried in order when the main model is overloaded or rate limited. */
  fallbackModels?: readonly string[];
  baseURL?: string;
  maxRetries?: number;
  /** Defaults to 16 000. */
  maxOutputTokens?: number;
  providerOptions?: ProviderOptions;
}

export function anthropicProvider(options: AnthropicProviderOptions): AssistantProvider {
  const anthropic = createAnthropic({ apiKey: options.apiKey ?? '', baseURL: options.baseURL });
  const ids = [options.model ?? DEFAULT_CLAUDE_MODEL, ...(options.fallbackModels ?? [])];
  return {
    name: 'anthropic',
    configured: Boolean(options.apiKey),
    models: ids.map((model) => withModelFacts({ model, languageModel: anthropic(model) })),
    quotaTimeZone: PACIFIC_TIME_ZONE,
    maxRetries: options.maxRetries ?? 2,
    maxOutputTokens: options.maxOutputTokens ?? 16_000,
    providerOptions: options.providerOptions,
    cacheSystemPrompt: true,
  };
}

/**
 * Groq's production chat models, strongest first, with the requests-per-day
 * limits Groq publishes. An account's own limits are on its Groq limits page;
 * they belong to the organization, so a second key does not add quota.
 */
export const GROQ_FREE_MODELS: readonly Required<QuotaModel>[] = [
  { model: 'openai/gpt-oss-120b', dailyLimit: 100 },
  { model: 'openai/gpt-oss-20b', dailyLimit: 100 },
];

/**
 * Groq's model that accepts images (up to 3 a request, 2 048 tokens each),
 * with its published requests-per-day limit. Groq calls it a preview model,
 * which it may withdraw at short notice, so the chat chain does not use it.
 */
export const GROQ_IMAGE_MODELS: readonly Required<QuotaModel>[] = [
  { model: 'qwen/qwen3.8-27b', dailyLimit: 100 },
];

/** How much a Groq `gpt-oss` model reasons before answering. */
export type GroqReasoning = 'low' | 'medium' | 'high';

/** Default reasoning effort for Groq: enough for tool choice, and easy on its tokens-per-minute limit. */
export const DEFAULT_GROQ_REASONING: GroqReasoning = 'low';

export interface GroqProviderOptions {
  apiKey: string | undefined;
  /**
   * Model chain, strongest first. Defaults to `GROQ_FREE_MODELS`. For a paid
   * tier pass plain model ids (no `dailyLimit`) to turn quota tracking off.
   */
  models?: readonly ModelInput[];
  baseURL?: string;
  quotaTimeZone?: string;
  maxRetries?: number;
  /** Groq counts this towards its tokens-per-minute limit, so it is unset by default. */
  maxOutputTokens?: number;
  providerOptions?: ProviderOptions;
  /**
   * Reasoning effort for the `gpt-oss` models. Default `'low'`; `false` leaves
   * Groq's default. `providerOptions.groq.reasoningEffort` overrides this, and
   * other models are left alone because their accepted values differ.
   */
  reasoning?: GroqReasoning | false;
}

export function groqProvider(options: GroqProviderOptions): AssistantProvider {
  const groq = createGroq({ apiKey: options.apiKey ?? '', baseURL: options.baseURL });
  const models = normalizeModels(options.models ?? GROQ_FREE_MODELS);
  const reasoning = options.reasoning ?? DEFAULT_GROQ_REASONING;
  return {
    name: 'groq',
    configured: Boolean(options.apiKey),
    models: models.map((entry) => withModelFacts({
      ...entry,
      languageModel: groq(entry.model),
      providerOptions: reasoning !== false && entry.model.startsWith('openai/gpt-oss-')
        ? { ...options.providerOptions, groq: { reasoningEffort: reasoning, ...options.providerOptions?.groq } }
        : options.providerOptions,
    })),
    quotaTimeZone: options.quotaTimeZone ?? 'UTC',
    maxRetries: options.maxRetries ?? (models.length > 1 ? 0 : 2),
    maxOutputTokens: options.maxOutputTokens,
    providerOptions: options.providerOptions,
  };
}

export interface CustomProviderOptions {
  name: string;
  models: ChainModel[];
  configured?: boolean;
  quotaTimeZone?: string;
  maxRetries?: number;
  maxOutputTokens?: number;
  providerOptions?: ProviderOptions;
  cacheSystemPrompt?: boolean;
}

/** Any AI SDK language models (OpenAI, Bedrock, Vertex, a mock in tests, …). */
export function customProvider(options: CustomProviderOptions): AssistantProvider {
  return {
    name: options.name,
    configured: options.configured ?? options.models.length > 0,
    models: options.models.map(withModelFacts),
    quotaTimeZone: options.quotaTimeZone ?? PACIFIC_TIME_ZONE,
    maxRetries: options.maxRetries ?? (options.models.length > 1 ? 0 : 2),
    maxOutputTokens: options.maxOutputTokens,
    providerOptions: options.providerOptions,
    cacheSystemPrompt: options.cacheSystemPrompt,
  };
}

/**
 * One link of a `providerChain`: a provider built with its own API key, and
 * where it sits in the order. Lower `priority` is tried first (1 before 2);
 * links without a priority keep their array position after the numbered ones.
 */
export interface ChainLink {
  provider: AssistantProvider;
  priority?: number;
  /** Overrides the provider's name in model ids and error reports. */
  name?: string;
}

export interface ProviderChainOptions {
  /** Defaults to the linked provider names joined with `+`. */
  name?: string;
  /** Defaults to 0 (fallback is immediate) when the chain has more than one model. */
  maxRetries?: number;
  /** Defaults to the first configured link's time zone. */
  quotaTimeZone?: string;
}

/**
 * Joins providers into one fallback chain, so a project can inject several
 * API keys (a free Gemini key, a second Gemini project, a paid Claude key…)
 * and rank them. Each model call walks the whole chain in priority order:
 * when a model's daily quota is used up, or it is rate limited or down, the
 * next model answers inline, even if it belongs to another provider.
 *
 * Links whose key is missing (`configured: false`) are left out, so the same
 * code works in environments that only set some of the keys. Each model keeps
 * its own provider's settings (output limit, provider options, prompt
 * caching), and the model ids stay unique: when two links share a model id
 * the later ones are prefixed with the link's name (`backup/gemini-2.5-flash`).
 */
export function providerChain(links: ReadonlyArray<ChainLink | AssistantProvider>, options: ProviderChainOptions = {}): AssistantProvider {
  const normalized = links
    .map((link, index) => ('provider' in link ? { ...link, index } : { provider: link, index }))
    .filter((link) => link.provider.configured && link.provider.models.length > 0)
    .sort((a, b) => rank(a.priority) - rank(b.priority) || a.index - b.index);
  const seen = new Set<string>();
  const models: ChainModel[] = [];
  for (const link of normalized) {
    const name = link.name ?? link.provider.name;
    for (const model of link.provider.models) {
      const id = seen.has(model.model) ? `${name}/${model.model}` : model.model;
      seen.add(id);
      models.push({ ...modelSettings(link.provider, model), ...model, model: id, provider: name });
    }
  }
  return {
    name: options.name ?? (normalized.map((link) => link.name ?? link.provider.name).join('+') || 'chain'),
    configured: models.length > 0,
    models,
    quotaTimeZone: options.quotaTimeZone ?? normalized[0]?.provider.quotaTimeZone ?? PACIFIC_TIME_ZONE,
    maxRetries: options.maxRetries ?? (models.length > 1 ? 0 : normalized[0]?.provider.maxRetries ?? 2),
  };
}

function rank(priority: number | undefined): number {
  return typeof priority === 'number' && Number.isFinite(priority) ? priority : Number.POSITIVE_INFINITY;
}

/**
 * The same provider with only the models that accept images, for reading
 * photos. A model whose support is unknown is left out; set `imageInput` on
 * it to keep it. With no such model the result is not `configured`. It only
 * filters: for Groq pass `models: GROQ_IMAGE_MODELS`, and filter providers
 * before joining them with `providerChain`.
 */
export function imageProvider(provider: AssistantProvider): AssistantProvider {
  const models = provider.models.filter((entry) => (entry.imageInput ?? acceptsImages(entry.model)) === true);
  return { ...provider, models, configured: provider.configured && models.length > 0 };
}

export type EnvSource = Record<string, string | undefined>;

/** Providers `providerFromEnv` can build. */
export type EnvProviderName = 'gemini' | 'anthropic' | 'groq';

const ENV_PROVIDERS: readonly EnvProviderName[] = ['gemini', 'anthropic', 'groq'];

/**
 * Picks the provider from environment variables, so switching an app to a
 * paid tier is a deployment setting rather than a code change. An app that
 * should hold only keys uses `assistantModels` instead.
 *
 * - `ASSISTANT_PROVIDER`: `gemini` (default when `GEMINI_API_KEY` is set),
 *   `anthropic` or `groq`; or a comma-separated priority list such as
 *   `gemini,groq`, which builds a `providerChain` in that order
 * - `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`: server-only keys
 * - `ASSISTANT_MODEL`: optional single model id; for Gemini and Groq it
 *   replaces the free chain and turns quota tracking off (use it for a paid
 *   tier). In a priority list Groq ignores it and keeps its own chain, since
 *   the id belongs to another provider
 *
 * With `images: true` the result has only models that accept images (see
 * `imageProvider`), and Groq uses `GROQ_IMAGE_MODELS` instead of its chat
 * models. Use it for a feature that reads photos. An `ASSISTANT_MODEL` that
 * reads text only, or that the library does not know, is left out too.
 *
 * Pass `process.env` in Node or `Deno.env.toObject()` in Deno.
 */
export function providerFromEnv(env: EnvSource, defaults: { provider?: EnvProviderName; images?: boolean } = {}): AssistantProvider {
  const requested = (env.ASSISTANT_PROVIDER ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name): name is EnvProviderName => (ENV_PROVIDERS as readonly string[]).includes(name));
  const model = env.ASSISTANT_MODEL?.trim() || undefined;
  const build = (name: EnvProviderName) => {
    if (name === 'anthropic') return anthropicProvider({ apiKey: env.ANTHROPIC_API_KEY, model });
    if (name === 'groq') return groqProvider({ apiKey: env.GROQ_API_KEY, models: model && requested.length <= 1 ? [model] : defaults.images ? GROQ_IMAGE_MODELS : undefined });
    return geminiProvider({ apiKey: env.GEMINI_API_KEY, models: model ? [model] : undefined });
  };
  const provider = requested.length > 1
    ? providerChain(requested.map(build))
    : build(requested[0] ?? defaults.provider ?? (env.GEMINI_API_KEY ? 'gemini' : 'anthropic'));
  return defaults.images ? imageProvider(provider) : provider;
}

/** What an app uses the models for. */
export type AssistantTask = 'chat' | 'photos';

/**
 * The one switch for photos on Groq. Off: a Groq key is never used for the
 * `photos` task. Groq's image model (`GROQ_IMAGE_MODELS`) is a preview model,
 * and apps take money amounts from photos, so it stays off until that model
 * has read a real set of them correctly.
 */
const GROQ_READS_PHOTOS = false;

export interface AssistantModelsOptions {
  task: AssistantTask;
  /** Allows Claude, which costs money, behind the free models. Default false. */
  paid?: boolean;
}

/**
 * The models for a task, chosen here so that an app holds only its API keys.
 * It reads `GEMINI_API_KEY`, `GROQ_API_KEY` and `ANTHROPIC_API_KEY` and nothing
 * else: a key means the service may be used, a missing one leaves it out.
 *
 * - `chat`: free Gemini, then Groq.
 * - `photos`: the same, with only models that accept images (see
 *   `GROQ_READS_PHOTOS` for Groq).
 * - Claude costs money, so it answers only when its key is the only one set,
 *   or with `paid: true`, and then goes last. A key that the task cannot use
 *   still counts: Groq's and Claude's keys alone give no photo model.
 *
 * Without a usable key the provider is not `configured`.
 */
export function assistantModels(env: EnvSource, { task, paid = false }: AssistantModelsOptions): AssistantProvider {
  if (task !== 'chat' && task !== 'photos') throw new TypeError("assistantModels: task must be 'chat' or 'photos'");
  const photos = task === 'photos';
  const gemini = env.GEMINI_API_KEY?.trim();
  const groq = env.GROQ_API_KEY?.trim();
  const claude = env.ANTHROPIC_API_KEY?.trim();
  // Filtered one by one, before they are joined, so that the retries and the
  // quota day come from the providers that are really in the chain.
  const providers = [
    geminiProvider({ apiKey: gemini }),
    groqProvider({ apiKey: photos && !GROQ_READS_PHOTOS ? undefined : groq, models: photos ? GROQ_IMAGE_MODELS : undefined }),
    anthropicProvider({ apiKey: paid || (!gemini && !groq) ? claude : undefined }),
  ]
    .map((provider) => (photos ? imageProvider(provider) : provider))
    .filter((provider) => provider.configured);
  return providers.length === 1 ? providers[0]! : providerChain(providers);
}
