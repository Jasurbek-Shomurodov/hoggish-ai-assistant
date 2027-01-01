import { PACIFIC_TIME_ZONE, DEFAULT_LIMITS, quotaDate, parseChatRequest, exhaustedModels, nextQuotaReset, trackedModels, encodeEvent, summarizeQuota, ERROR_STATUS } from './chunk-2WTQ3SDZ.js';
export { ASSISTANT_ERROR_CODES, DEFAULT_LIMITS, ERROR_STATUS, PACIFIC_TIME_ZONE, REQUESTS_PER_QUESTION, createMemoryQuotaStore, encodeEvent, estimateTokens, exhaustedModels, isAssistantErrorCode, nextQuotaReset, parseChatRequest, parseEventChunk, quotaDate, readEventStream, summarizeQuota, trackedModels, trimHistory } from './chunk-2WTQ3SDZ.js';
import { streamText, APICallError, tool, asSchema, RetryError } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';

// src/confirm.ts
var CONFIRMATION_TTL_MS = 60 * 60 * 1e3;
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, item]) => item !== void 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}
var keys = /* @__PURE__ */ new Map();
function hmacKey(secret) {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    keys.set(secret, key);
  }
  return key;
}
function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function fromHex(hex) {
  if (!/^(?:[0-9a-f]{2})+$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}
function message(issuedAt, payload) {
  return new TextEncoder().encode(`${issuedAt}
${payload.id}
${payload.name}
${stableStringify(payload.input)}`);
}
async function signConfirmation(secret, payload, now = Date.now()) {
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), message(now, payload));
  return `${now}.${toHex(signature)}`;
}
async function verifyConfirmation(secret, token, payload, now = Date.now()) {
  if (typeof token !== "string") return false;
  const [issued, hex, extra] = token.split(".");
  const issuedAt = Number(issued);
  const signature = fromHex(hex ?? "");
  if (extra !== void 0 || !Number.isSafeInteger(issuedAt) || !signature) return false;
  if (issuedAt > now + 6e4 || now - issuedAt > CONFIRMATION_TTL_MS) return false;
  return crypto.subtle.verify("HMAC", await hmacKey(secret), signature, message(issuedAt, payload));
}
var COOLDOWN_MS = {
  daily: 60 * 6e4,
  rate: 6e4,
  missing: 60 * 6e4,
  unavailable: 6e4
};
var ModelTimeoutError = class extends Error {
  constructor(model, timeoutMs) {
    super(`No response from ${model} within ${timeoutMs} ms`);
    this.model = model;
    this.timeoutMs = timeoutMs;
    this.name = "ModelTimeoutError";
  }
  model;
  timeoutMs;
};
function rootError(error) {
  return RetryError.isInstance(error) ? error.lastError ?? error : error;
}
function statusCode(error) {
  const root = rootError(error);
  if (APICallError.isInstance(root)) return root.statusCode;
  const status = root?.statusCode ?? root?.status;
  return typeof status === "number" ? status : void 0;
}
function isDailyQuotaError(message2) {
  return /per[\s_-]?day|PerDay|daily/i.test(message2 ?? "");
}
function errorText(error) {
  const root = rootError(error);
  const parts = [];
  if (root instanceof Error) parts.push(root.message);
  if (APICallError.isInstance(root) && root.responseBody) parts.push(root.responseBody);
  return parts.join("\n");
}
var BAD_TOOL_CALL = /tool_use_failed|output_parse_failed|failed_generation|failed to call a function|invalid tool call generated|tool call validation failed|failed to parse tool call|parsing failed/i;
function isRequestRejection(error) {
  const status = statusCode(error);
  if (status === 413) return /tokens per (minute|day)|rate_limit_exceeded/i.test(errorText(error));
  return status === 400 && BAD_TOOL_CALL.test(errorText(error));
}
function retryDelayMs(error) {
  if (statusCode(error) !== 429) return void 0;
  const match = /try again in (?=\d)(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s|(\d+(?:\.\d+)?)ms)?/i.exec(errorText(error));
  if (!match) return void 0;
  const [hours, minutes, seconds, millis] = match.slice(1).map((part) => Number(part ?? 0));
  const delay = Math.ceil(((hours * 60 + minutes) * 60 + seconds) * 1e3 + millis);
  return delay > 0 ? delay : void 0;
}
function fallbackReason(error) {
  if (error instanceof ModelTimeoutError) return "unavailable";
  const status = statusCode(error);
  if (status === 429) return isDailyQuotaError(errorText(error)) && retryDelayMs(error) === void 0 ? "daily" : "rate";
  if (status === 404) return "missing";
  if (status === 500 || status === 502 || status === 503 || status === 504 || status === 529) return "unavailable";
  return null;
}
var Cooldowns = class {
  constructor(clock = Date.now) {
    this.clock = clock;
  }
  clock;
  until = /* @__PURE__ */ new Map();
  /** Skips `model` until `until` (epoch ms), or for the reason's default duration. */
  set(model, reason, until) {
    this.until.set(model, Math.max(this.until.get(model) ?? 0, until ?? this.clock() + COOLDOWN_MS[reason]));
  }
  isCooling(model) {
    return (this.until.get(model) ?? 0) > this.clock();
  }
  clear() {
    this.until.clear();
  }
};
function modelsToTry(chain, skip, cooldowns) {
  const preferred = chain.filter((entry) => !skip.has(entry.model) && !cooldowns.isCooling(entry.model));
  if (preferred.length) return preferred;
  return chain.filter((entry) => !cooldowns.isCooling(entry.model));
}
var ChainExhaustedError = class extends Error {
  constructor(errors) {
    super("Every model in the chain is unavailable or out of quota");
    this.errors = errors;
    this.name = "ChainExhaustedError";
  }
  errors;
};
var CONTEXT_WINDOWS = [
  ["gemini-", 1048576],
  ["claude-haiku-4-5", 2e5],
  ["claude-sonnet-4-5", 2e5],
  ["claude-opus-4-5", 2e5],
  ["claude-opus-4-1", 2e5],
  ["claude-3", 2e5],
  ["claude-", 1e6],
  ["gpt-oss-", 131072],
  ["qwen3.8-27b", 131072]
];
var IMAGE_INPUT = [
  ["gemini-", true],
  ["claude-", true],
  ["gpt-oss-", false],
  ["qwen3.8-27b", true]
];
function byPrefix(table, model) {
  const id = model.slice(model.lastIndexOf("/") + 1);
  let best;
  for (const entry of table) {
    if (id.startsWith(entry[0]) && (!best || entry[0].length > best[0].length)) best = entry;
  }
  return best?.[1];
}
function contextWindowFor(model) {
  return byPrefix(CONTEXT_WINDOWS, model);
}
function acceptsImages(model) {
  return byPrefix(IMAGE_INPUT, model);
}
function modelSettings(provider, model) {
  return {
    maxOutputTokens: model.maxOutputTokens ?? provider.maxOutputTokens,
    providerOptions: model.providerOptions ?? provider.providerOptions,
    cacheSystemPrompt: model.cacheSystemPrompt ?? provider.cacheSystemPrompt
  };
}
var GEMINI_FREE_MODELS = [
  { model: "gemini-3.8-flash", dailyLimit: 20 },
  { model: "gemini-3.7-flash", dailyLimit: 20 },
  { model: "gemini-3.6-flash", dailyLimit: 20 },
  { model: "gemini-3.5-flash-lite", dailyLimit: 500 },
  { model: "gemini-3.1-flash-lite", dailyLimit: 500 },
  { model: "gemini-2.5-flash", dailyLimit: 20 },
  { model: "gemini-2.5-flash-lite", dailyLimit: 20 }
];
var DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
function normalizeModels(models) {
  return models.map((entry) => typeof entry === "string" ? { model: entry } : { ...entry });
}
function withModelFacts(entry) {
  const contextWindow = entry.contextWindow ?? contextWindowFor(entry.model);
  const imageInput = entry.imageInput ?? acceptsImages(entry.model);
  return { ...entry, ...contextWindow ? { contextWindow } : {}, ...imageInput === void 0 ? {} : { imageInput } };
}
var DEFAULT_GEMINI_THINKING = "low";
var GEMINI_THINKING_BUDGETS = { minimal: 0, low: 1024, medium: 8192, high: 24576 };
function geminiThinkingOptions(model, thinking) {
  const id = model.slice(model.lastIndexOf("/") + 1);
  const thinkingConfig = id.startsWith("gemini-2.") ? { thinkingBudget: GEMINI_THINKING_BUDGETS[thinking] } : { thinkingLevel: thinking };
  return { google: { thinkingConfig } };
}
function withGeminiThinking(model, thinking, options) {
  if (thinking === false) return options;
  const defaults = geminiThinkingOptions(model, thinking);
  return { ...options, google: { ...defaults.google, ...options?.google } };
}
function geminiProvider(options) {
  const google = createGoogleGenerativeAI({ apiKey: options.apiKey ?? "", baseURL: options.baseURL });
  const models = normalizeModels(options.models ?? GEMINI_FREE_MODELS);
  const thinking = options.thinking ?? DEFAULT_GEMINI_THINKING;
  return {
    name: "gemini",
    configured: Boolean(options.apiKey),
    models: models.map((entry) => withModelFacts({
      ...entry,
      languageModel: google(entry.model),
      providerOptions: withGeminiThinking(entry.model, thinking, options.providerOptions)
    })),
    quotaTimeZone: options.quotaTimeZone ?? PACIFIC_TIME_ZONE,
    maxRetries: options.maxRetries ?? (models.length > 1 ? 0 : 2),
    maxOutputTokens: options.maxOutputTokens,
    providerOptions: options.providerOptions
  };
}
function anthropicProvider(options) {
  const anthropic = createAnthropic({ apiKey: options.apiKey ?? "", baseURL: options.baseURL });
  const ids = [options.model ?? DEFAULT_CLAUDE_MODEL, ...options.fallbackModels ?? []];
  return {
    name: "anthropic",
    configured: Boolean(options.apiKey),
    models: ids.map((model) => withModelFacts({ model, languageModel: anthropic(model) })),
    quotaTimeZone: PACIFIC_TIME_ZONE,
    maxRetries: options.maxRetries ?? 2,
    maxOutputTokens: options.maxOutputTokens ?? 16e3,
    providerOptions: options.providerOptions,
    cacheSystemPrompt: true
  };
}
var GROQ_FREE_MODELS = [
  { model: "openai/gpt-oss-120b", dailyLimit: 100 },
  { model: "openai/gpt-oss-20b", dailyLimit: 100 }
];
var GROQ_IMAGE_MODELS = [
  { model: "qwen/qwen3.8-27b", dailyLimit: 100 }
];
var DEFAULT_GROQ_REASONING = "low";
function groqProvider(options) {
  const groq = createGroq({ apiKey: options.apiKey ?? "", baseURL: options.baseURL });
  const models = normalizeModels(options.models ?? GROQ_FREE_MODELS);
  const reasoning = options.reasoning ?? DEFAULT_GROQ_REASONING;
  return {
    name: "groq",
    configured: Boolean(options.apiKey),
    models: models.map((entry) => withModelFacts({
      ...entry,
      languageModel: groq(entry.model),
      providerOptions: reasoning !== false && entry.model.startsWith("openai/gpt-oss-") ? { ...options.providerOptions, groq: { reasoningEffort: reasoning, ...options.providerOptions?.groq } } : options.providerOptions
    })),
    quotaTimeZone: options.quotaTimeZone ?? "UTC",
    maxRetries: options.maxRetries ?? (models.length > 1 ? 0 : 2),
    maxOutputTokens: options.maxOutputTokens,
    providerOptions: options.providerOptions
  };
}
function customProvider(options) {
  return {
    name: options.name,
    configured: options.configured ?? options.models.length > 0,
    models: options.models.map(withModelFacts),
    quotaTimeZone: options.quotaTimeZone ?? PACIFIC_TIME_ZONE,
    maxRetries: options.maxRetries ?? (options.models.length > 1 ? 0 : 2),
    maxOutputTokens: options.maxOutputTokens,
    providerOptions: options.providerOptions,
    cacheSystemPrompt: options.cacheSystemPrompt
  };
}
function providerChain(links, options = {}) {
  const normalized = links.map((link, index) => "provider" in link ? { ...link, index } : { provider: link, index }).filter((link) => link.provider.configured && link.provider.models.length > 0).sort((a, b) => rank(a.priority) - rank(b.priority) || a.index - b.index);
  const seen = /* @__PURE__ */ new Set();
  const models = [];
  for (const link of normalized) {
    const name = link.name ?? link.provider.name;
    for (const model of link.provider.models) {
      const id = seen.has(model.model) ? `${name}/${model.model}` : model.model;
      seen.add(id);
      models.push({ ...modelSettings(link.provider, model), ...model, model: id, provider: name });
    }
  }
  return {
    name: options.name ?? (normalized.map((link) => link.name ?? link.provider.name).join("+") || "chain"),
    configured: models.length > 0,
    models,
    quotaTimeZone: options.quotaTimeZone ?? normalized[0]?.provider.quotaTimeZone ?? PACIFIC_TIME_ZONE,
    maxRetries: options.maxRetries ?? (models.length > 1 ? 0 : normalized[0]?.provider.maxRetries ?? 2)
  };
}
function rank(priority) {
  return typeof priority === "number" && Number.isFinite(priority) ? priority : Number.POSITIVE_INFINITY;
}
function imageProvider(provider) {
  const models = provider.models.filter((entry) => (entry.imageInput ?? acceptsImages(entry.model)) === true);
  return { ...provider, models, configured: provider.configured && models.length > 0 };
}
var ENV_PROVIDERS = ["gemini", "anthropic", "groq"];
function providerFromEnv(env, defaults = {}) {
  const requested = (env.ASSISTANT_PROVIDER ?? "").split(",").map((name) => name.trim().toLowerCase()).filter((name) => ENV_PROVIDERS.includes(name));
  const model = env.ASSISTANT_MODEL?.trim() || void 0;
  const build = (name) => {
    if (name === "anthropic") return anthropicProvider({ apiKey: env.ANTHROPIC_API_KEY, model });
    if (name === "groq") return groqProvider({ apiKey: env.GROQ_API_KEY, models: model && requested.length <= 1 ? [model] : defaults.images ? GROQ_IMAGE_MODELS : void 0 });
    return geminiProvider({ apiKey: env.GEMINI_API_KEY, models: model ? [model] : void 0 });
  };
  const provider = requested.length > 1 ? providerChain(requested.map(build)) : build(requested[0] ?? defaults.provider ?? (env.GEMINI_API_KEY ? "gemini" : "anthropic"));
  return defaults.images ? imageProvider(provider) : provider;
}
function assistantModels(env, { task, paid = false }) {
  if (task !== "chat" && task !== "photos") throw new TypeError("assistantModels: task must be 'chat' or 'photos'");
  const photos = task === "photos";
  const gemini = env.GEMINI_API_KEY?.trim();
  const groq = env.GROQ_API_KEY?.trim();
  const claude = env.ANTHROPIC_API_KEY?.trim();
  const providers = [
    geminiProvider({ apiKey: gemini }),
    groqProvider({ apiKey: photos && true ? void 0 : groq, models: photos ? GROQ_IMAGE_MODELS : void 0 }),
    anthropicProvider({ apiKey: paid || !gemini && !groq ? claude : void 0 })
  ].map((provider) => photos ? imageProvider(provider) : provider).filter((provider) => provider.configured);
  return providers.length === 1 ? providers[0] : providerChain(providers);
}
function defineTool(tool) {
  return tool;
}
var ToolError = class extends Error {
  constructor(message2) {
    super(message2);
    this.name = "ToolError";
  }
};
async function needsConfirmation(tool, input) {
  if (typeof tool.needsConfirmation === "function") return Boolean(await tool.needsConfirmation(input));
  return Boolean(tool.needsConfirmation);
}
async function validateToolInput(tool, input) {
  const schema = asSchema(tool.inputSchema);
  if (!schema.validate) return { ok: true, value: input };
  const result = await schema.validate(input);
  if (result.success) return { ok: true, value: result.value };
  return { ok: false, message: result.error instanceof Error ? result.error.message : "Invalid input" };
}
async function executeTool(tool, input, options, onError) {
  try {
    const result = await tool.execute(input, options);
    return { result: result === void 0 ? null : result };
  } catch (error) {
    if (options.signal.aborted) throw error;
    if (error instanceof ToolError) return { result: error.message, isError: true };
    onError?.(error);
    return { result: "The tool failed. Tell the user it could not be completed.", isError: true };
  }
}
function toBase64(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 32768) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 32768));
  }
  return btoa(binary);
}

// src/loop.ts
var MAX_ROUNDS = 8;
var FIRST_TOKEN_TIMEOUT_MS = 3e4;
var FOREIGN_THOUGHT_SIGNATURE = "skip_thought_signature_validator";
function withoutGoogleSignature(options, replacement) {
  if (!options?.google || !("thoughtSignature" in options.google)) {
    return replacement ? { ...options, google: { ...options?.google, thoughtSignature: replacement } } : options;
  }
  const { thoughtSignature: _dropped, ...google } = options.google;
  return { ...options, google: replacement ? { ...google, thoughtSignature: replacement } : google };
}
function messagesFor(turns, model) {
  return turns.map(({ message: message2, producer }) => {
    if (!producer || producer === model || message2.role !== "assistant" || typeof message2.content === "string") return message2;
    const content = message2.content.filter((part) => part.type !== "reasoning").map((part) => {
      const providerOptions = "providerOptions" in part ? part.providerOptions : void 0;
      if (part.type === "tool-call") return { ...part, providerOptions: withoutGoogleSignature(providerOptions, FOREIGN_THOUGHT_SIGNATURE) };
      return providerOptions ? { ...part, providerOptions: withoutGoogleSignature(providerOptions) } : part;
    });
    return { ...message2, content };
  });
}
function sdkTools(tools) {
  const set = {};
  for (const [name, definition] of Object.entries(tools)) {
    set[name] = tool({ description: definition.description, inputSchema: definition.inputSchema });
  }
  return set;
}
function instructions(cacheSystemPrompt, system, context) {
  const messages = [{
    role: "system",
    content: system,
    ...cacheSystemPrompt ? { providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } } : {}
  }];
  if (context?.trim()) messages.push({ role: "system", content: context });
  return messages;
}
function jsonValue(value) {
  try {
    return JSON.parse(JSON.stringify(value ?? null));
  } catch {
    return String(value);
  }
}
function toolResultMessage(results) {
  return {
    role: "tool",
    content: results.map(({ call, outcome }) => ({
      type: "tool-result",
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      output: outcome.isError ? typeof outcome.result === "string" ? { type: "error-text", value: outcome.result } : { type: "error-json", value: jsonValue(outcome.result) } : { type: "json", value: jsonValue(outcome.result) }
    }))
  };
}
var AbortedError = class extends Error {
  constructor() {
    super("The request was aborted");
    this.name = "AbortError";
  }
};
function callSignal(parent, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort(parent.reason);
  if (parent.aborted) onAbort();
  else parent.addEventListener("abort", onAbort, { once: true });
  let timer = timeoutMs > 0 ? setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs) : void 0;
  const stop = () => {
    if (timer !== void 0) clearTimeout(timer);
    timer = void 0;
  };
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    stop,
    dispose: () => {
      stop();
      parent.removeEventListener("abort", onAbort);
    }
  };
}
var RESPONSE_PARTS = /* @__PURE__ */ new Set(["text-delta", "text-start", "reasoning-start", "reasoning-delta", "tool-input-start", "tool-call", "finish-step"]);
async function runTurn(options) {
  const { provider, send, signal, tools, cooldowns } = options;
  const maxRounds = options.maxRounds ?? MAX_ROUNDS;
  const firstTokenTimeoutMs = options.firstTokenTimeoutMs ?? FIRST_TOKEN_TIMEOUT_MS;
  const skip = new Set(options.skipModels ?? []);
  const toolSet = sdkTools(tools);
  const systemFor = (entry) => instructions(modelSettings(provider, entry).cacheSystemPrompt, options.system, options.context);
  const turns = options.history.map((message2) => ({ message: message2, producer: null }));
  let textSent = options.history.length > 0 && options.history[options.history.length - 1].role === "assistant";
  async function runCalls(calls) {
    return Promise.all(calls.map(async (call) => {
      send({ type: "tool", name: call.toolName, id: call.toolCallId });
      const definition = tools[call.toolName];
      if (!definition) return { call, outcome: { result: `Unknown tool ${call.toolName}`, isError: true } };
      if (call.invalid) {
        const message2 = call.error instanceof Error ? call.error.message : "Invalid tool input";
        return { call, outcome: { result: `Invalid input: ${message2}`, isError: true } };
      }
      const outcome = await executeTool(definition, call.input, {
        signal,
        toolCallId: call.toolCallId,
        attachFile: (file) => send({ type: "file", fileName: file.fileName, mimeType: file.mimeType, data: toBase64(file.data) })
      }, (error) => options.onToolError?.(error, call.toolName));
      return { call, outcome };
    }));
  }
  if (options.confirmed) {
    const { id, name, input } = options.confirmed;
    const call = { toolCallId: id, toolName: name, input };
    const last = turns[turns.length - 1];
    const toolCallPart = {
      type: "tool-call",
      toolCallId: id,
      toolName: name,
      input,
      providerOptions: { google: { thoughtSignature: FOREIGN_THOUGHT_SIGNATURE } }
    };
    if (last && last.message.role === "assistant" && typeof last.message.content === "string") {
      last.message = { role: "assistant", content: [{ type: "text", text: last.message.content }, toolCallPart] };
    } else {
      turns.push({ message: { role: "assistant", content: [toolCallPart] }, producer: null });
    }
    turns.push({ message: toolResultMessage(await runCalls([call])), producer: null });
  }
  async function streamRound() {
    const candidates = modelsToTry(provider.models, skip, cooldowns);
    const errors = [];
    for (const entry of candidates) {
      let roundText = false;
      let accepted = false;
      const settings = modelSettings(provider, entry);
      const call = callSignal(signal, firstTokenTimeoutMs);
      try {
        const result = streamText({
          model: entry.languageModel,
          instructions: systemFor(entry),
          messages: messagesFor(turns, entry.model),
          tools: toolSet,
          maxRetries: provider.maxRetries,
          ...settings.maxOutputTokens ? { maxOutputTokens: settings.maxOutputTokens } : {},
          ...settings.providerOptions ? { providerOptions: settings.providerOptions } : {},
          abortSignal: call.signal,
          // The AI SDK's default logs the whole error, whose requestBodyValues
          // hold the prompt, history and tool results. Errors still reach the
          // stream below and the handler's content-free `onError`.
          onError: () => {
          }
        });
        const calls = [];
        let finishReason;
        for await (const part of result.stream) {
          if (!accepted && RESPONSE_PARTS.has(part.type)) {
            accepted = true;
            call.stop();
            options.onModelRequest?.(entry.model, "ok");
            send({
              type: "model",
              model: entry.model,
              ...entry.provider ?? provider.name ? { provider: entry.provider ?? provider.name } : {},
              ...entry.contextWindow ? { contextWindow: entry.contextWindow } : {}
            });
          }
          switch (part.type) {
            case "text-delta":
              if (!part.text) break;
              send({ type: "text", text: !roundText && textSent ? `

${part.text}` : part.text });
              roundText = true;
              textSent = true;
              break;
            case "tool-call":
              calls.push(part);
              break;
            case "finish-step":
              finishReason = part.finishReason;
              if (typeof part.usage.inputTokens === "number") {
                send({ type: "usage", model: entry.model, inputTokens: part.usage.inputTokens, outputTokens: part.usage.outputTokens ?? 0 });
              }
              break;
            case "error":
              throw call.timedOut() ? new ModelTimeoutError(entry.model, firstTokenTimeoutMs) : part.error;
            case "abort":
              throw call.timedOut() ? new ModelTimeoutError(entry.model, firstTokenTimeoutMs) : new AbortedError();
            default:
              break;
          }
        }
        if (signal.aborted) throw new AbortedError();
        if (call.timedOut()) throw new ModelTimeoutError(entry.model, firstTokenTimeoutMs);
        const responseMessages = await result.responseMessages;
        return { model: entry.model, calls, finishReason, roundText, responseMessages };
      } catch (error) {
        if (signal.aborted) throw error;
        const reason = call.timedOut() && !roundText ? "unavailable" : fallbackReason(error);
        if (roundText || reason === null && !isRequestRejection(error)) throw error;
        if (reason !== null) {
          const delay = retryDelayMs(error);
          const until = reason === "daily" ? nextQuotaReset(/* @__PURE__ */ new Date(), provider.quotaTimeZone).getTime() : delay === void 0 ? void 0 : Date.now() + delay;
          cooldowns.set(entry.model, reason, until);
        }
        if (reason === "daily") {
          skip.add(entry.model);
          options.onModelRequest?.(entry.model, "daily_limit");
        }
        errors.push(call.timedOut() ? new ModelTimeoutError(entry.model, firstTokenTimeoutMs) : error);
      } finally {
        call.dispose();
      }
    }
    throw new ChainExhaustedError(errors);
  }
  for (let round = 0; ; round += 1) {
    if (round >= maxRounds) {
      send({ type: "error", code: "TOO_LONG" });
      return;
    }
    const { model, calls, finishReason, roundText, responseMessages } = await streamRound();
    if (calls.length === 0) {
      if (!roundText && (finishReason === "content-filter" || !textSent)) {
        send({ type: "error", code: "REFUSED" });
      }
      return;
    }
    if (finishReason === "length") {
      send({ type: "error", code: "TOO_LONG" });
      return;
    }
    for (const message2 of responseMessages) {
      turns.push({ message: message2, producer: message2.role === "assistant" ? model : null });
    }
    const proposals = [];
    for (const call of calls) {
      const definition = tools[call.toolName];
      if (definition && !call.invalid && await needsConfirmation(definition, call.input)) proposals.push(call);
    }
    if (proposals.length) {
      for (const call of proposals) {
        const definition = tools[call.toolName];
        const checked = await validateToolInput(definition, call.input);
        if (!checked.ok) continue;
        const summary = definition.describe ? await definition.describe(checked.value) : void 0;
        const token = options.confirmationSecret ? await signConfirmation(options.confirmationSecret, { id: call.toolCallId, name: call.toolName, input: call.input }) : void 0;
        send({
          type: "confirm",
          id: call.toolCallId,
          name: call.toolName,
          input: call.input,
          ...summary ? { summary } : {},
          ...token ? { token } : {}
        });
      }
      return;
    }
    turns.push({ message: toolResultMessage(await runCalls(calls)), producer: null });
  }
}

// src/handler.ts
var AssistantError = class extends Error {
  constructor(code, message2) {
    super(message2 ?? code);
    this.code = code;
    this.name = "AssistantError";
  }
  code;
};
function defaultOnError(error, info) {
  console.error("[hoggish-assistant]", info.stage, {
    ...info,
    name: error instanceof Error ? error.name : typeof error
  });
}
function errorCode(error) {
  if (error instanceof AssistantError) return error.code;
  if (error instanceof ChainExhaustedError || fallbackReason(error) !== null) return "BUSY";
  return "SERVER_ERROR";
}
function createAssistantHandler(options) {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const cooldowns = new Cooldowns();
  const onError = options.onError ?? defaultOnError;
  const extraHeaders = options.headers ?? {};
  function json(body, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extraHeaders }
    });
  }
  function errorResponse(code) {
    return json({ error: code }, ERROR_STATUS[code]);
  }
  async function authorize(request, context) {
    try {
      const ctx = await options.authorize(request, context);
      if (ctx === null || ctx === void 0) return { ok: false, response: errorResponse("UNAUTHORIZED") };
      return { ok: true, ctx };
    } catch (error) {
      if (error instanceof AssistantError) return { ok: false, response: errorResponse(error.code) };
      onError(error, { stage: "authorize" });
      return { ok: false, response: errorResponse("SERVER_ERROR") };
    }
  }
  async function resolveProvider(ctx) {
    return typeof options.provider === "function" ? options.provider(ctx) : options.provider;
  }
  async function loadQuota(provider, day) {
    if (!options.quotaStore || trackedModels(provider.models).length === 0) return null;
    try {
      return await options.quotaStore.load(day);
    } catch (error) {
      onError(error, { stage: "quota", provider: provider.name });
      return null;
    }
  }
  function summarize(provider, rows, now) {
    if (!rows) return null;
    return summarizeQuota(provider.models, rows, now, {
      timeZone: provider.quotaTimeZone,
      requestsPerQuestion: options.requestsPerQuestion
    });
  }
  async function quota(provider) {
    if (!provider.configured) return null;
    const now = /* @__PURE__ */ new Date();
    return summarize(provider, await loadQuota(provider, quotaDate(now, provider.quotaTimeZone)), now);
  }
  function nextModel(provider, rows) {
    if (!provider.configured) return null;
    const skip = rows ? exhaustedModels(provider.models, rows) : [];
    const entry = modelsToTry(provider.models, new Set(skip), cooldowns)[0];
    if (!entry) return null;
    const providerName = entry.provider ?? provider.name;
    return {
      model: entry.model,
      ...providerName ? { provider: providerName } : {},
      ...entry.contextWindow ? { contextWindow: entry.contextWindow } : {}
    };
  }
  async function checkConfirmation(confirmation, tools) {
    const definition = tools[confirmation.name];
    if (!definition?.needsConfirmation) return "INVALID_REQUEST";
    if (options.confirmationSecret) {
      const valid = await verifyConfirmation(options.confirmationSecret, confirmation.token, confirmation);
      if (!valid) return "FORBIDDEN";
    }
    const checked = await validateToolInput(definition, confirmation.input);
    if (!checked.ok) return "INVALID_REQUEST";
    return { ...confirmation, input: checked.value };
  }
  async function chat(request) {
    const raw = await request.json().catch(() => null);
    const access = await authorize(request, raw && typeof raw === "object" ? raw.context : void 0);
    if (!access.ok) return access.response;
    const body = parseChatRequest(raw, limits);
    if (!body) return errorResponse("INVALID_REQUEST");
    const { ctx } = access;
    let provider;
    let system;
    let context;
    let tools;
    let day;
    let rows;
    try {
      provider = await resolveProvider(ctx);
      if (!provider.configured || provider.models.length === 0) return errorResponse("NOT_CONFIGURED");
      day = quotaDate(/* @__PURE__ */ new Date(), provider.quotaTimeZone);
      [system, context, tools, rows] = await Promise.all([
        typeof options.system === "function" ? options.system(ctx) : options.system,
        options.context?.(ctx),
        options.tools?.(ctx) ?? {},
        loadQuota(provider, day)
      ]);
    } catch (error) {
      if (error instanceof AssistantError) return errorResponse(error.code);
      onError(error, { stage: "setup" });
      return errorResponse("SERVER_ERROR");
    }
    let confirmed;
    if (body.confirmation) {
      const checked = await checkConfirmation(body.confirmation, tools);
      if (typeof checked === "string") return errorResponse(checked);
      confirmed = checked;
    }
    const store = rows ? options.quotaStore : void 0;
    const pending = [];
    const record = (model, result) => {
      if (!store || !trackedModels(provider.models).some((entry) => entry.model === model)) return;
      pending.push(store.record(day, model, result).catch((error) => onError(error, { stage: "quota", provider: provider.name })));
    };
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event) => {
          try {
            controller.enqueue(encoder.encode(encodeEvent(event)));
          } catch {
          }
        };
        try {
          await runTurn({
            provider,
            system,
            context,
            history: body.messages,
            tools,
            send,
            signal: request.signal,
            maxRounds: options.maxRounds ?? MAX_ROUNDS,
            firstTokenTimeoutMs: options.firstTokenTimeoutMs,
            skipModels: rows ? exhaustedModels(provider.models, rows) : void 0,
            cooldowns,
            onModelRequest: record,
            onToolError: (error, tool) => onError(error, { stage: "tool", provider: provider.name, tool }),
            confirmationSecret: options.confirmationSecret,
            confirmed
          });
          send({ type: "done" });
        } catch (error) {
          if (!request.signal.aborted) {
            onError(error, { stage: "model", provider: provider.name, status: statusCode(error) });
            send({ type: "error", code: errorCode(error) });
          }
        } finally {
          await Promise.allSettled(pending);
          try {
            controller.close();
          } catch {
          }
        }
      }
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
        ...extraHeaders
      }
    });
  }
  async function usage(request) {
    let context;
    const param = new URL(request.url).searchParams.get("context");
    if (param) {
      try {
        context = JSON.parse(param);
      } catch {
        return errorResponse("INVALID_REQUEST");
      }
    }
    const access = await authorize(request, context);
    if (!access.ok) return access.response;
    try {
      const provider = await resolveProvider(access.ctx);
      const now = /* @__PURE__ */ new Date();
      const rows = provider.configured ? await loadQuota(provider, quotaDate(now, provider.quotaTimeZone)) : null;
      const body = { provider: provider.name, model: nextModel(provider, rows), quota: summarize(provider, rows, now) };
      return json(body);
    } catch (error) {
      onError(error, { stage: "quota" });
      const body = { provider: null, model: null, quota: null };
      return json(body);
    }
  }
  async function handle(request) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: extraHeaders });
    if (request.method === "GET") return usage(request);
    if (request.method === "POST") return chat(request);
    return new Response(null, { status: 405, headers: { Allow: "GET, POST, OPTIONS", ...extraHeaders } });
  }
  return {
    chat,
    usage,
    handle,
    quota: async (provider) => {
      if (provider) return quota(provider);
      if (typeof options.provider === "function") return null;
      return quota(options.provider);
    }
  };
}

export { AssistantError, CONFIRMATION_TTL_MS, CONTEXT_WINDOWS, COOLDOWN_MS, ChainExhaustedError, Cooldowns, DEFAULT_CLAUDE_MODEL, DEFAULT_GEMINI_THINKING, DEFAULT_GROQ_REASONING, FIRST_TOKEN_TIMEOUT_MS, FOREIGN_THOUGHT_SIGNATURE, GEMINI_FREE_MODELS, GROQ_FREE_MODELS, GROQ_IMAGE_MODELS, MAX_ROUNDS, ModelTimeoutError, ToolError, acceptsImages, anthropicProvider, assistantModels, contextWindowFor, createAssistantHandler, customProvider, defineTool, errorCode, fallbackReason, geminiProvider, geminiThinkingOptions, groqProvider, imageProvider, isDailyQuotaError, modelsToTry, providerChain, providerFromEnv, runTurn, signConfirmation, toBase64, verifyConfirmation };
//# sourceMappingURL=server.js.map
//# sourceMappingURL=server.js.map