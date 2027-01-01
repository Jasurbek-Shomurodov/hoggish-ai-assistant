import { AssistantErrorCode, RequestLimits, ModelInfo, ChatMessage, AssistantEvent, ConfirmedCall } from './index.js';
export { ASSISTANT_ERROR_CODES, ChatRequestBody, ConfirmationRequest, DEFAULT_LIMITS, ERROR_STATUS, UsageInfo, encodeEvent, estimateTokens, isAssistantErrorCode, parseChatRequest, parseEventChunk, readEventStream, trimHistory } from './index.js';
import { a as QuotaModel, b as QuotaSummary, Q as QuotaStore, R as RequestResult } from './quota-DBUQslDa.js';
export { M as ModelQuota, c as ModelUsageRow, P as PACIFIC_TIME_ZONE, d as QuotaOptions, e as REQUESTS_PER_QUESTION, f as createMemoryQuotaStore, g as exhaustedModels, n as nextQuotaReset, q as quotaDate, s as summarizeQuota, t as trackedModels } from './quota-DBUQslDa.js';
import { LanguageModel } from 'ai';
import { a as AssistantTools } from './tools-Bze-ziwC.js';
export { A as AssistantFile, b as AssistantTool, T as ToolError, c as ToolRunOptions, d as defineTool, t as toBase64 } from './tools-Bze-ziwC.js';

/** Provider-specific call options, keyed by provider (`google`, `anthropic`, …). */
type ProviderOptions = Record<string, Record<string, unknown>>;
/** Call settings that a model in a chain may override from its provider. */
interface ModelSettings {
    maxOutputTokens?: number;
    providerOptions?: ProviderOptions;
    /** Mark the stable system prompt cacheable (Anthropic prompt caching). */
    cacheSystemPrompt?: boolean;
}
/** One model in a fallback chain. */
interface ChainModel extends QuotaModel, ModelSettings {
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
declare const CONTEXT_WINDOWS: ReadonlyArray<readonly [prefix: string, tokens: number]>;
/** Context window for a model id, ignoring a `name/` prefix; undefined when unknown. */
declare function contextWindowFor(model: string): number | undefined;
/** Whether a model id accepts images, ignoring a `name/` prefix; undefined when unknown. */
declare function acceptsImages(model: string): boolean | undefined;
/**
 * A configured provider: an ordered model chain (strongest first) plus call
 * settings. Build one with `geminiProvider`, `anthropicProvider`,
 * `groqProvider` or `customProvider`, or let `assistantModels` choose from the keys an app has.
 */
interface AssistantProvider extends ModelSettings {
    name: string;
    /** False when the server-side API key is missing. */
    configured: boolean;
    models: ChainModel[];
    /** Time zone whose midnight resets the daily limits. */
    quotaTimeZone: string;
    /** AI SDK retries per model. Chains default to 0 so fallback is immediate. */
    maxRetries: number;
}
type ModelInput = string | (QuotaModel & {
    contextWindow?: number;
    imageInput?: boolean;
});
/**
 * Free-tier Gemini models, strongest first, with their requests-per-day
 * limits. Each model has its own quota, so the chain walks down as they run out.
 */
declare const GEMINI_FREE_MODELS: readonly Required<QuotaModel>[];
declare const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
/** How much a Gemini model may think before answering. `'minimal'` turns thinking off where the model allows it. */
type GeminiThinking = 'minimal' | 'low' | 'medium' | 'high';
/** Default thinking effort for Gemini: enough for tool choice, without seconds of silence. */
declare const DEFAULT_GEMINI_THINKING: GeminiThinking;
/**
 * Provider options that set a Gemini model's thinking effort. Gemini 3 models
 * take a level; Gemini 2.5 models take a token budget. Thinking is on by
 * default and runs before every call, including the ones that only pick a
 * tool, so a low setting removes several seconds from each round.
 */
declare function geminiThinkingOptions(model: string, thinking: GeminiThinking): ProviderOptions;
interface GeminiProviderOptions {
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
declare function geminiProvider(options: GeminiProviderOptions): AssistantProvider;
interface AnthropicProviderOptions {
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
declare function anthropicProvider(options: AnthropicProviderOptions): AssistantProvider;
/**
 * Groq's production chat models, strongest first, with the requests-per-day
 * limits Groq publishes. An account's own limits are on its Groq limits page;
 * they belong to the organization, so a second key does not add quota.
 */
declare const GROQ_FREE_MODELS: readonly Required<QuotaModel>[];
/**
 * Groq's model that accepts images (up to 3 a request, 2 048 tokens each),
 * with its published requests-per-day limit. Groq calls it a preview model,
 * which it may withdraw at short notice, so the chat chain does not use it.
 */
declare const GROQ_IMAGE_MODELS: readonly Required<QuotaModel>[];
/** How much a Groq `gpt-oss` model reasons before answering. */
type GroqReasoning = 'low' | 'medium' | 'high';
/** Default reasoning effort for Groq: enough for tool choice, and easy on its tokens-per-minute limit. */
declare const DEFAULT_GROQ_REASONING: GroqReasoning;
interface GroqProviderOptions {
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
declare function groqProvider(options: GroqProviderOptions): AssistantProvider;
interface CustomProviderOptions {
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
declare function customProvider(options: CustomProviderOptions): AssistantProvider;
/**
 * One link of a `providerChain`: a provider built with its own API key, and
 * where it sits in the order. Lower `priority` is tried first (1 before 2);
 * links without a priority keep their array position after the numbered ones.
 */
interface ChainLink {
    provider: AssistantProvider;
    priority?: number;
    /** Overrides the provider's name in model ids and error reports. */
    name?: string;
}
interface ProviderChainOptions {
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
declare function providerChain(links: ReadonlyArray<ChainLink | AssistantProvider>, options?: ProviderChainOptions): AssistantProvider;
/**
 * The same provider with only the models that accept images, for reading
 * photos. A model whose support is unknown is left out; set `imageInput` on
 * it to keep it. With no such model the result is not `configured`. It only
 * filters: for Groq pass `models: GROQ_IMAGE_MODELS`, and filter providers
 * before joining them with `providerChain`.
 */
declare function imageProvider(provider: AssistantProvider): AssistantProvider;
type EnvSource = Record<string, string | undefined>;
/** Providers `providerFromEnv` can build. */
type EnvProviderName = 'gemini' | 'anthropic' | 'groq';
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
declare function providerFromEnv(env: EnvSource, defaults?: {
    provider?: EnvProviderName;
    images?: boolean;
}): AssistantProvider;
/** What an app uses the models for. */
type AssistantTask = 'chat' | 'photos';
interface AssistantModelsOptions {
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
declare function assistantModels(env: EnvSource, { task, paid }: AssistantModelsOptions): AssistantProvider;

/** Throw from `authorize` (or other callbacks) to answer with a specific code. */
declare class AssistantError extends Error {
    readonly code: AssistantErrorCode;
    constructor(code: AssistantErrorCode, message?: string);
}
type ErrorStage = 'authorize' | 'model' | 'tool' | 'quota' | 'setup';
interface ErrorInfo {
    stage: ErrorStage;
    provider?: string;
    tool?: string;
    status?: number;
}
type MaybePromise<T> = T | Promise<T>;
interface AssistantHandlerOptions<CTX> {
    /**
     * Authenticates the request and returns the app's context (user, tenant,
     * permissions). `context` is the client's `context` value, unvalidated.
     * Return null for UNAUTHORIZED; throw `AssistantError('FORBIDDEN')` etc.
     */
    authorize: (request: Request, context: unknown) => MaybePromise<CTX | null | undefined>;
    provider: AssistantProvider | ((ctx: CTX) => MaybePromise<AssistantProvider>);
    /** Stable system prompt, identical across requests so it can be cached. */
    system: string | ((ctx: CTX) => MaybePromise<string>);
    /** Per-request context appended after the system prompt (date, tenant name, locale…). */
    context?: (ctx: CTX) => MaybePromise<string>;
    /** Tools for this request; defaults to none. */
    tools?: (ctx: CTX) => MaybePromise<AssistantTools>;
    /** Daily request counts for quota-tracked models. */
    quotaStore?: QuotaStore;
    /** Model calls per question. Default 8. */
    maxRounds?: number;
    /**
     * How long a model may stay silent before the call is abandoned and the
     * next model in the chain is tried. Default 30 000 ms; 0 disables.
     */
    firstTokenTimeoutMs?: number;
    limits?: Partial<RequestLimits>;
    /** Signs confirmation proposals so only calls the server proposed can run. Recommended. */
    confirmationSecret?: string;
    /** Used for the "questions left" estimate. Default 3. */
    requestsPerQuestion?: number;
    /** Extra headers on every response (CORS for Edge Functions, for example). */
    headers?: Record<string, string>;
    /** Logs failures. Defaults to a console.error without message content. */
    onError?: (error: unknown, info: ErrorInfo) => void;
}
/** Body of the usage endpoint (GET). */
interface UsageResponse {
    provider: string | null;
    /** The model that would answer the next question; null when none is available. */
    model: ModelInfo | null;
    /** Null when the provider is not quota-tracked or usage cannot be read. */
    quota: QuotaSummary | null;
}
interface AssistantHandler {
    /** POST: one chat turn, streamed as NDJSON events. */
    chat(request: Request): Promise<Response>;
    /** GET: `{ provider, model, quota }`; `quota` is null for untracked providers. */
    usage(request: Request): Promise<Response>;
    /** Routes POST to `chat`, GET to `usage` and answers OPTIONS (for one Edge Function). */
    handle(request: Request): Promise<Response>;
    /** Today's quota summary without a request, e.g. for server-rendered pages. */
    quota(provider?: AssistantProvider): Promise<QuotaSummary | null>;
}
/** Maps a failure during a turn to the code shown to the user. */
declare function errorCode(error: unknown): AssistantErrorCode;
/**
 * Creates a framework-agnostic assistant endpoint using Web Request/Response.
 * Create it once at module scope so per-model cooldowns survive between
 * requests on a warm instance.
 */
declare function createAssistantHandler<CTX>(options: AssistantHandlerOptions<CTX>): AssistantHandler;

/**
 * Why a model failed in a way that should move the turn to the next model:
 * - `daily`: per-day quota used up (recorded in the quota store)
 * - `rate`: per-minute or other short-lived 429
 * - `missing`: the model id does not exist for this key (404)
 * - `unavailable`: provider overloaded or failing (500, 503, 529)
 *
 * `isRequestRejection` covers failures that are about one request instead.
 */
type FallbackReason = 'daily' | 'rate' | 'missing' | 'unavailable';
/**
 * How long this server instance skips a model after each kind of failure.
 * A daily quota lasts until the quota day resets; callers pass that instant
 * to `Cooldowns.set`, and this value is only the fallback when they do not.
 */
declare const COOLDOWN_MS: Record<FallbackReason, number>;
/** A model call that produced nothing within the first-token timeout. */
declare class ModelTimeoutError extends Error {
    readonly model: string;
    readonly timeoutMs: number;
    constructor(model: string, timeoutMs: number);
}
/** Gemini says which quota a 429 hit; only a per-day limit lasts until reset. */
declare function isDailyQuotaError(message: string | undefined): boolean;
declare function fallbackReason(error: unknown): FallbackReason | null;
/** Per-instance memory of models that recently failed. */
declare class Cooldowns {
    private readonly clock;
    private readonly until;
    constructor(clock?: () => number);
    /** Skips `model` until `until` (epoch ms), or for the reason's default duration. */
    set(model: string, reason: FallbackReason, until?: number): void;
    isCooling(model: string): boolean;
    clear(): void;
}
/**
 * Models to try for one model call, strongest first. Models recorded as used
 * up or cooling down are skipped; if that leaves nothing, the full chain is
 * tried anyway, because the provider is the final authority on its quota.
 * Models cooling down after a failure on this instance are never retried early.
 */
declare function modelsToTry<T extends {
    model: string;
}>(chain: readonly T[], skip: ReadonlySet<string>, cooldowns: Cooldowns): T[];
/** Thrown when every model in the chain failed with a fallback error. */
declare class ChainExhaustedError extends Error {
    readonly errors: unknown[];
    constructor(errors: unknown[]);
}

/** Model calls per question; each tool round is one call. */
declare const MAX_ROUNDS = 8;
/**
 * How long a model call may stay silent before the turn moves to the next
 * model. Once a model has started responding there is no limit.
 */
declare const FIRST_TOKEN_TIMEOUT_MS = 30000;
/**
 * Google documents this value for function-call parts the current model did
 * not produce. It is used when a fallback switches models partway through one
 * answer, because thought signatures are tied to the model that made them.
 */
declare const FOREIGN_THOUGHT_SIGNATURE = "skip_thought_signature_validator";
interface TurnOptions {
    provider: AssistantProvider;
    /** Stable instructions, identical across requests (cacheable). */
    system: string;
    /** Per-request context (user, tenant, date, locale…). */
    context?: string;
    history: ChatMessage[];
    tools: AssistantTools;
    send: (event: AssistantEvent) => void;
    signal: AbortSignal;
    maxRounds?: number;
    /** Silence allowed before a model call is abandoned for the next model. Default 30 000 ms; 0 disables. */
    firstTokenTimeoutMs?: number;
    /** Models recorded as out of daily quota. */
    skipModels?: Iterable<string>;
    cooldowns: Cooldowns;
    onModelRequest?: (model: string, result: RequestResult) => void;
    onToolError?: (error: unknown, toolName: string) => void;
    confirmationSecret?: string;
    /** A tool call the user confirmed; it runs before the model is called. */
    confirmed?: ConfirmedCall;
}
/**
 * Streams one answer: a bounded loop of model calls and tool calls. Each
 * model call walks the provider's chain until one model accepts it; once text
 * has streamed for a call, errors are no longer retried on another model.
 */
declare function runTurn(options: TurnOptions): Promise<void>;

/**
 * Signed confirmation tokens. The server is stateless (history lives in the
 * browser), so a confirmed tool call comes back from the client. With a
 * `confirmationSecret`, the handler only runs calls whose id, name and input
 * match a proposal it signed recently. Uses Web Crypto, so it runs anywhere.
 */
declare const CONFIRMATION_TTL_MS: number;
interface ConfirmationPayload {
    id: string;
    name: string;
    input: unknown;
}
declare function signConfirmation(secret: string, payload: ConfirmationPayload, now?: number): Promise<string>;
declare function verifyConfirmation(secret: string, token: unknown, payload: ConfirmationPayload, now?: number): Promise<boolean>;

export { AssistantError, AssistantErrorCode, AssistantEvent, AssistantTools, CONFIRMATION_TTL_MS, CONTEXT_WINDOWS, COOLDOWN_MS, ChainExhaustedError, ChatMessage, ConfirmedCall, Cooldowns, DEFAULT_CLAUDE_MODEL, DEFAULT_GEMINI_THINKING, DEFAULT_GROQ_REASONING, FIRST_TOKEN_TIMEOUT_MS, FOREIGN_THOUGHT_SIGNATURE, GEMINI_FREE_MODELS, GROQ_FREE_MODELS, GROQ_IMAGE_MODELS, MAX_ROUNDS, ModelInfo, ModelTimeoutError, QuotaModel, QuotaStore, QuotaSummary, RequestLimits, RequestResult, acceptsImages, anthropicProvider, assistantModels, contextWindowFor, createAssistantHandler, customProvider, errorCode, fallbackReason, geminiProvider, geminiThinkingOptions, groqProvider, imageProvider, isDailyQuotaError, modelsToTry, providerChain, providerFromEnv, runTurn, signConfirmation, verifyConfirmation };
export type { AnthropicProviderOptions, AssistantHandler, AssistantHandlerOptions, AssistantModelsOptions, AssistantProvider, AssistantTask, ChainLink, ChainModel, CustomProviderOptions, EnvProviderName, EnvSource, ErrorInfo, ErrorStage, FallbackReason, GeminiProviderOptions, GeminiThinking, GroqProviderOptions, GroqReasoning, ModelInput, ModelSettings, ProviderChainOptions, ProviderOptions, TurnOptions, UsageResponse };
