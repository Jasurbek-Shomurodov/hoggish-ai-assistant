/**
 * Server entry: the Web Request/Response handler, providers, tools and the
 * fallback chain. Runs in Node (Next.js route handlers), Deno (Supabase Edge
 * Functions) and other fetch-based runtimes; nothing here needs Node APIs.
 */
export * from './index';
export {
  AssistantError,
  createAssistantHandler,
  errorCode,
  type AssistantHandler,
  type AssistantHandlerOptions,
  type ErrorInfo,
  type ErrorStage,
  type UsageResponse,
} from './handler';
export {
  CONTEXT_WINDOWS,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_THINKING,
  DEFAULT_GROQ_REASONING,
  GEMINI_FREE_MODELS,
  GROQ_FREE_MODELS,
  GROQ_IMAGE_MODELS,
  acceptsImages,
  anthropicProvider,
  assistantModels,
  contextWindowFor,
  customProvider,
  geminiProvider,
  geminiThinkingOptions,
  groqProvider,
  imageProvider,
  providerChain,
  providerFromEnv,
  type AnthropicProviderOptions,
  type AssistantModelsOptions,
  type AssistantProvider,
  type AssistantTask,
  type ChainLink,
  type ChainModel,
  type ModelSettings,
  type ProviderChainOptions,
  type CustomProviderOptions,
  type EnvProviderName,
  type EnvSource,
  type GeminiProviderOptions,
  type GeminiThinking,
  type GroqProviderOptions,
  type GroqReasoning,
  type ModelInput,
  type ProviderOptions,
} from './providers';
export {
  ToolError,
  defineTool,
  toBase64,
  type AssistantFile,
  type AssistantTool,
  type AssistantTools,
  type ToolRunOptions,
} from './tools';
export {
  COOLDOWN_MS,
  ChainExhaustedError,
  Cooldowns,
  ModelTimeoutError,
  fallbackReason,
  isDailyQuotaError,
  modelsToTry,
  type FallbackReason,
} from './fallback';
export { FIRST_TOKEN_TIMEOUT_MS, FOREIGN_THOUGHT_SIGNATURE, MAX_ROUNDS, runTurn, type TurnOptions } from './loop';
export { CONFIRMATION_TTL_MS, signConfirmation, verifyConfirmation } from './confirm';
