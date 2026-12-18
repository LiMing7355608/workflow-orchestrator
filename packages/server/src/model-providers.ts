import { randomUUID } from 'node:crypto';
import { Agent as HttpDispatcher, type Dispatcher } from 'undici';
import type { AgentCancelRequest, AgentProfile, AgentRunner, AgentRunRequest, AgentRunResult } from '@orchestrator/core';
import { z } from 'zod';
import { ownedPath, readOptional, writeAtomic } from './project-files.js';
import { httpTokens } from './token-usage.js';
import { activeKey, belongsToRun } from './runner-key.js';
import { reasoningIdSchema, reasoningOptions } from './reasoning.js';
import type { ProviderKeyProtector } from './provider-key-protector.js';

const apiKeySchema = z.string().trim().min(1).max(2048).regex(/^[\x21-\x7e]+$/);

export const externalModelId = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$/, '请输入服务商提供的模型 ID。');
export const providerInput = z.object({
  label: z.string().trim().min(1).max(60),
  protocol: z.enum(['openai', 'anthropic']),
  baseUrl: z.string().trim().url().max(600),
  apiKey: apiKeySchema.optional(),
  model: externalModelId.optional(),
  timeoutSeconds: z.number().int().min(30).max(900).optional(),
  maxOutputTokens: z.number().int().min(64).max(32768).optional(),
  streaming: z.boolean().optional(),
  reasoning: z.object({
    format: z.enum(['openai', 'deepseek', 'anthropic', 'toggle']),
    levels: z.array(reasoningIdSchema).min(1).max(12),
  }).optional(),
});

export type ProviderInput = z.infer<typeof providerInput>;
interface Provider extends ProviderInput { id: string; protectedApiKey?: string }
const encryptedKey = z.string().min(1).max(16_384);
const storedProviders = z.array(providerInput.extend({ id: z.string(), protectedApiKey: encryptedKey.optional() })
  .refine((provider) => !provider.apiKey || !provider.protectedApiKey));
export interface ReasoningLevel { id: string; label: string }
export interface ModelReasoning { levels: ReasoningLevel[]; defaultId?: string }
export interface ModelOption { id: string; name: string; group?: string; reasoning?: ModelReasoning }
export interface ModelDirectory {
  models: ModelOption[];
  defaultModel?: string;
  selectedModel?: string;
  source: string;
  checkedAt: string;
  message?: string;
}

type Diagnostic = NonNullable<AgentRunResult['diagnostic']>;

export class ProviderError extends Error {
  constructor(message: string, readonly status = 422, readonly diagnostic?: Diagnostic) { super(message); }
}

function normalize(input: ProviderInput): ProviderInput {
  const url = new URL(input.baseUrl);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.hash || url.search) {
    throw new ProviderError('请提供 HTTPS 服务地址。HTTP 可用于本机接口。');
  }
  url.pathname = url.pathname.replace(/\/(?:chat\/completions|messages|models)\/?$/, '').replace(/\/+$/, '');
  if ((!url.pathname || url.pathname === '/') && url.origin !== 'https://api.deepseek.com') url.pathname = '/v1';
  if (input.reasoning && (input.reasoning.format === 'anthropic' && input.protocol !== 'anthropic' ||
    ['openai', 'toggle'].includes(input.reasoning.format) && input.protocol !== 'openai')) {
    throw new ProviderError('思考档位的请求格式需与接口协议一致。');
  }
  if (input.reasoning?.format === 'toggle' && input.reasoning.levels.some((level) => level !== 'on' && level !== 'off')) {
    throw new ProviderError('开关型推理接口只接受开启和关闭。');
  }
  return { ...input, baseUrl: url.toString().replace(/\/$/, '') };
}

function publicProvider({ apiKey, protectedApiKey, ...provider }: Provider, desktop: boolean) {
  const keyUnavailable = desktop ? Boolean(apiKey) : Boolean(protectedApiKey);
  return { ...provider, hasKey: Boolean(apiKey || protectedApiKey), ...(keyUnavailable ? { keyUnavailable } : {}) };
}

function keyScope(provider: Provider) {
  return [provider.id, provider.protocol, provider.baseUrl];
}

function unavailableKey() {
  return new ProviderError('系统密钥保护不可用或原密钥无法解锁。请使用保存时的桌面账户重试，或在系统密钥保护可用后重新录入密钥。', 503);
}

function requestId(response: Response): string | undefined {
  const value = response.headers.get('x-request-id') ?? response.headers.get('request-id');
  return value && /^[A-Za-z0-9_.:-]{1,160}$/.test(value) ? value : undefined;
}

// Completion calls already use an absolute AbortSignal. Avoid Node fetch's
// separate header/body deadline masking the user's timeout during long prefill.
function completionTransport() {
  const agent = new HttpDispatcher({ connections: 1, pipelining: 0 });
  return {
    dispatcher: {
      dispatch: (options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandlers) =>
        agent.dispatch({ ...options, headersTimeout: 0, bodyTimeout: 0 }, handler),
    },
    close: () => agent.destroy(),
  };
}
type CompletionDispatcher = ReturnType<typeof completionTransport>['dispatcher'];

async function request(input: ProviderInput, path: string, signal: AbortSignal,
  body?: { stream: boolean; [key: string]: unknown }, dispatcher?: CompletionDispatcher) {
  const headers = new Headers({ Accept: body?.stream ? 'text/event-stream, application/json' : 'application/json' });
  if (body) headers.set('Content-Type', 'application/json');
  if (input.protocol === 'anthropic') {
    headers.set('anthropic-version', '2023-06-01');
    if (input.apiKey) headers.set('x-api-key', input.apiKey);
  } else if (input.apiKey) {
    headers.set('Authorization', 'Bearer ' + input.apiKey);
  }
  let response: Response;
  try {
    const init: RequestInit = { method: body ? 'POST' : 'GET', headers,
      body: body ? JSON.stringify(body) : undefined, signal, redirect: 'error' };
    // Node fetch only invokes dispatch. Browser RequestInit does not define this extension.
    if (dispatcher) Object.assign(init, { dispatcher });
    response = await fetch(input.baseUrl + path, init);
  } catch {
    signal.throwIfAborted();
    throw new ProviderError('无法连接模型接口，请检查服务地址和网络。', 502, { kind: 'connection' });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const upstreamTimeout = response.status === 408 || response.status === 504;
    const detail = response.status === 401 || response.status === 403 ? '请检查密钥和模型权限。' :
      response.status === 429 ? '请检查额度和速率限制，稍后再试。' :
      upstreamTimeout ? '请求已被模型服务或网关提前终止，并非本机调用达到时限。请缩短输入，或检查上游网关的超时设置。' : '';
    throw new ProviderError('模型接口返回 HTTP ' + response.status + '。' + detail, 502,
      { kind: 'http', status: response.status, requestId: requestId(response), ...(upstreamTimeout ? { timeoutSource: 'provider' as const } : {}) });
  }
  return response;
}

async function readJson(response: Response, limit = 4 * 1024 * 1024): Promise<unknown> {
  if (!response.body) throw new ProviderError('模型接口未返回内容。', 502);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let value = '';
  try {
    for (;;) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      size += chunk.byteLength;
      if (size > limit) throw new ProviderError('模型接口返回内容过大。', 502);
      value += decoder.decode(chunk, { stream: true });
    }
    return JSON.parse(value + decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof SyntaxError) throw new ProviderError('模型接口返回的数据格式无效。', 502);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

const modelResponse = z.object({
  data: z.array(z.object({ id: z.string(), display_name: z.string().optional(), name: z.string().optional(),
    effort: z.object({ supported_levels: z.array(z.string()).optional(), default_level: z.string().optional() }).nullish(),
    supported_reasoning_efforts: z.array(z.string()).nullish(),
    capabilities: z.record(z.unknown()).nullish(),
  })),
  has_more: z.boolean().optional(), last_id: z.string().nullable().optional(),
});

function officialDeepSeek(provider: ProviderInput) {
  return new URL(provider.baseUrl).hostname === 'api.deepseek.com';
}

function suppliedReasoning(provider: ProviderInput, model: string) {
  return model === provider.model && provider.reasoning;
}

export async function listProviderModels(input: ProviderInput): Promise<ModelDirectory> {
  const provider = normalize(input);
  const signal = AbortSignal.timeout(12_000);
  const items = new Map<string, ModelOption>();
  let message: string | undefined;
  try {
    let cursor = '';
    for (let page = 0; page < 10; page++) {
      const path = '/models' + (cursor ? '?after_id=' + encodeURIComponent(cursor) : '');
      const data = modelResponse.parse(await readJson(await request(provider, path, signal)));
      for (const model of data.data) {
        if (!externalModelId.safeParse(model.id).success) continue;
        const configured = suppliedReasoning(provider, model.id);
        const advertised = model.effort?.supported_levels ?? model.supported_reasoning_efforts ??
          Object.entries(obj(model.capabilities?.effort)).filter(([, value]) => obj(value).supported === true).map(([key]) => key);
        const levels = officialDeepSeek(provider) && model.effort?.supported_levels?.length ? ['off', ...advertised] : advertised;
        const reasoning = reasoningOptions(configured ? configured.levels : levels, model.effort?.default_level);
        items.set(model.id, { id: model.id, name: model.display_name ?? model.name ?? model.id,
          ...(reasoning ? { reasoning } : {}) });
      }
      if (provider.protocol !== 'anthropic' || !data.has_more || !data.last_id || data.last_id === cursor) break;
      cursor = data.last_id;
    }
  } catch (error) {
    if (!provider.model || !provider.reasoning) throw error;
    message = '服务商模型目录暂不可用，已读取此模型配置的思考档位。';
  }
  if (provider.model && provider.reasoning && !items.has(provider.model)) {
    items.set(provider.model, { id: provider.model, name: provider.model, reasoning: reasoningOptions(provider.reasoning.levels) });
  }
  return { models: [...items.values()], defaultModel: input.model, source: message ? '已保存的模型设置' : '服务商模型列表',
    checkedAt: new Date().toISOString(), message };
}

export class ModelProviders {
  private items: Provider[] = [];
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string, private readonly protector?: ProviderKeyProtector) {}

  async load() {
    const raw = await readOptional(await ownedPath(this.root, 'model-providers.json'));
    if (!raw) return;
    try {
      const parsed = storedProviders.parse(JSON.parse(raw));
      this.items = parsed.map(({ id, ...entry }) => ({ id, ...normalize(entry) }));
    } catch {
      // Never include a parse error: malformed JSON can embed a credential in error text.
      throw new ProviderError('模型接口配置文件无效。原文件未修改。');
    }
    if (!this.protector || !this.items.some(({ apiKey }) => apiKey)) return;
    try {
      this.items = await this.persist(this.items);
    } catch {
      // Keep the original file and allow other features to launch. An unmigrated key
      // cannot be used in the desktop path; a later successful save/start retries protection.
    }
  }

  list() { return this.items.map((provider) => publicProvider(provider, Boolean(this.protector))); }
  get(id: string) { return this.items.find((item) => item.id === id); }

  private async resolveKey(provider: Provider): Promise<string | undefined> {
    if (provider.protectedApiKey) {
      try {
        if (!this.protector) throw unavailableKey();
        const envelope: unknown = JSON.parse(await this.protector.open(provider.protectedApiKey));
        const [id, protocol, baseUrl, key] = z.tuple([z.string(), z.string(), z.string(), apiKeySchema]).parse(envelope);
        if (id !== provider.id || protocol !== provider.protocol || baseUrl !== provider.baseUrl) throw unavailableKey();
        return key;
      } catch { throw unavailableKey(); }
    }
    if (this.protector && provider.apiKey) throw unavailableKey();
    return provider.apiKey;
  }

  async resolveProvider(id: string): Promise<ProviderInput | undefined> {
    const stored = this.get(id);
    if (!stored) return undefined;
    const { id: _id, protectedApiKey: _protected, ...provider } = stored;
    return { ...provider, apiKey: await this.resolveKey(stored) };
  }

  async withStoredKey(id: string | undefined, input: ProviderInput): Promise<ProviderInput> {
    const config = normalize(input);
    const previous = id ? this.get(id) : undefined;
    const sameService = previous?.baseUrl === config.baseUrl && previous.protocol === config.protocol;
    return { ...config, apiKey: config.apiKey ?? (sameService ? await this.resolveKey(previous) : undefined) };
  }

  profiles(): AgentProfile[] {
    return this.items.map(({ id, label, model, timeoutSeconds, streaming }) => ({
      id, label, vendor: '自定义模型', logo: '', transport: 'http-model',
      defaultModel: model,
      launch: { bin: 'http-model', args: [], stdin: true, parser: 'plain' },
      capabilities: { structured: true, tools: false, resume: false, streaming: streaming !== false },
      availability: 'ready', enabled: true, session: { derive: 'none', resumeArgs: [] },
      permissionArgs: { default: [], 'accept-edits': [], auto: [], 'bypass-permissions': [] },
      timeoutMs: (timeoutSeconds ?? 240) * 1000,
      ...(timeoutSeconds === undefined ? { longTurnTimeoutMs: 900_000 } : {}),
    }));
  }

  private async persist(items: Provider[]): Promise<Provider[]> {
    const protectedItems: Provider[] = [];
    for (const entry of items) {
      if (!entry.apiKey || !this.protector) { protectedItems.push(entry); continue; }
      const { apiKey, ...metadata } = entry;
      try {
        const cipher = encryptedKey.parse(await this.protector.seal(JSON.stringify([...keyScope(entry), apiKey])));
        protectedItems.push({ ...metadata, protectedApiKey: cipher });
      } catch { throw unavailableKey(); }
    }
    // Rename only once every plaintext key has been sealed. No migration backups.
    await writeAtomic(await ownedPath(this.root, 'model-providers.json'), JSON.stringify(protectedItems, null, 2) + '\n', 0o600);
    return protectedItems;
  }

  private change(mutate: (items: Provider[]) => Provider[]) {
    const next = this.pending.catch(() => {}).then(async () => {
      this.items = await this.persist(mutate(this.items));
      return this.list();
    });
    this.pending = next;
    return next;
  }

  save(id: string | undefined, input: ProviderInput) {
    const provider = normalize(input);
    return this.change((items) => {
      if (!this.protector && provider.apiKey && items.some((entry) => entry.protectedApiKey)) throw unavailableKey();
      if (!id) return [...items, { ...provider, id: 'provider-' + randomUUID() }];
      const previous = items.find((entry) => entry.id === id);
      if (!previous) throw new ProviderError('没有找到该模型接口。', 404);
      // A key may be reused only for the exact protocol and service URL.
      const sameService = previous.baseUrl === provider.baseUrl && previous.protocol === provider.protocol;
      return items.map((entry) => entry.id === id
        ? { ...provider, id, apiKey: provider.apiKey ?? (sameService ? previous.apiKey : undefined),
            protectedApiKey: !provider.apiKey && sameService ? previous.protectedApiKey : undefined }
        : entry);
    });
  }

  remove(id: string) { return this.change((items) => items.filter((entry) => entry.id !== id)); }
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

// Termination is a protocol fact, not an inference from nonempty text.
function completionState(value: Record<string, unknown>, protocol: ProviderInput['protocol']) {
  const first = obj(Array.isArray(value.choices) ? value.choices[0] : undefined);
  const item = obj(first.message ?? first.delta);
  const delta = obj(value.delta);
  const reason = protocol === 'openai' ? first.finish_reason : value.stop_reason ?? delta.stop_reason;
  const fail = (message: string, kind: Diagnostic['kind'] = 'response') => new ProviderError(message, 502, { kind });
  if (reason === 'length' || reason === 'max_tokens') {
    return { error: fail('模型回复达到输出 Token 上限。请提高上限或缩短议题后再试。', 'truncated') };
  }
  if (reason === 'content_filter' || reason === 'refusal') {
    return { error: fail('模型回复被服务商过滤或拒绝，未完成本次调用。') };
  }
  const blocks = Array.isArray(value.content) ? value.content : [value.content_block];
  const usesTool = protocol === 'openai'
    ? (Array.isArray(item.tool_calls) && item.tool_calls.length > 0) || Boolean(item.function_call)
    : blocks.some((block) => ['tool_use', 'server_tool_use'].includes(String(obj(block).type)));
  if (usesTool || reason === 'tool_calls' || reason === 'function_call' || reason === 'tool_use') {
    return { error: fail('模型请求调用工具；当前网页接口只接收文本回复，未执行工具。') };
  }
  if (reason === 'pause_turn') return { error: fail('模型暂停回复，未自动续接本次调用。') };
  if (reason == null) return {};
  const normal = protocol === 'openai' ? reason === 'stop' : reason === 'end_turn' || reason === 'stop_sequence';
  return normal ? { complete: true } : { error: fail('模型返回了无法确认的结束状态，未计为完成。') };
}

function completion(value: unknown, protocol: ProviderInput['protocol'], stream: boolean): string {
  const data = obj(value);
  if (data.error || data.type === 'error') throw new ProviderError('模型在生成回复时返回错误。', 502, { kind: 'response' });
  const first = obj(Array.isArray(data.choices) ? data.choices[0] : undefined);
  if (protocol === 'anthropic') {
    if (stream) {
      const part = obj(data.delta);
      const block = obj(data.content_block);
      const text = part.type === 'text_delta' ? part.text : block.type === 'text' ? block.text : undefined;
      return typeof text === 'string' ? text : '';
    }
    return (Array.isArray(data.content) ? data.content : []).map((part) =>
      part?.type === 'text' && typeof part.text === 'string' ? part.text : '',
    ).join('');
  }
  const item = obj(stream ? first.delta : first.message);
  return typeof item.content === 'string' ? item.content : '';
}

async function readReply(response: Response, protocol: ProviderInput['protocol'], emit: (part: string) => void, onUsage?: AgentRunRequest['onUsage']) {
  let rawUsage: Record<string, unknown> = {};
  let observedModel: string | undefined;
  function observe(value: Record<string, unknown>) {
    if (!onUsage) return;
    const packet = protocol === 'anthropic' && value.type === 'message_start' ? obj(value.message) : value;
    if (typeof packet.model === 'string' && externalModelId.safeParse(packet.model).success) observedModel = packet.model;
    if (packet.usage && (protocol === 'openai' || !value.type || value.type === 'message' || value.type === 'message_start' || value.type === 'message_delta')) {
      rawUsage = { ...rawUsage, ...obj(packet.usage) };
      const tokens = httpTokens(rawUsage, protocol);
      if (Object.keys(tokens).length) onUsage({ key:'final',source:'http',tokens,model:observedModel });
    }
  }
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (mediaType !== 'text/event-stream') {
    const data = await readJson(response);
    observe(obj(data));
    const text = completion(data, protocol, false);
    const state = completionState(obj(data), protocol);
    if (state.error) throw state.error;
    if (!state.complete) throw new ProviderError('模型回复未报告正常结束状态。', 502, { kind: 'response' });
    emit(text);
    return;
  }
  if (!response.body) throw new ProviderError('模型接口没有返回流。', 502);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let trailingCR = false;
  const maxFrameLength = 1024 * 1024;
  let data: string[] = [];
  let eventLength = 0;
  let doneFrame = false;
  let completed = false;
  let incomplete: ProviderError | undefined;
  function checkLength(length: number) {
    if (length > maxFrameLength) throw new ProviderError('模型返回了过长的流式数据块。', 502, { kind: 'response' });
  }
  function dispatch() {
    if (!data.length) return;
    const event = data.join('\n');
    data = [];
    eventLength = 0;
    if (event === '[DONE]') { if (protocol === 'openai') doneFrame = true; return; }
    let frame: unknown;
    try { frame = JSON.parse(event); }
    catch { throw new ProviderError('模型返回了无法读取的流式数据。', 502, { kind: 'response' }); }
    const value = obj(frame);
    observe(value);
    if (protocol === 'anthropic' && value.type === 'message_stop') doneFrame = true;
    const state = completionState(value, protocol);
    if (state.complete) completed = true;
    // Keep draining for accounting. A later normal marker cannot erase an abnormal one.
    incomplete ??= state.error;
    const text = completion(frame, protocol, true);
    if (text && !incomplete) emit(text);
  }
  function line(value: string) {
    if (value.startsWith('data:')) {
      eventLength += value.length;
      checkLength(eventLength);
      data.push(value.slice(5).trimStart());
    }
    else if (!value) dispatch();
  }
  try {
    // Drain the HTTP response through EOF. Some gateways send the final
    // marker before flushing usage/accounting and report early cancellation.
    for (;;) {
      const { value, done } = await reader.read();
      const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
      // WHATWG SSE §9.2.5: LF, CR and CRLF are all line breaks. A CRLF split
      // across two reads must not terminate an event between its data lines.
      let start = 0;
      for (const match of text.matchAll(/\r\n?|\n/g)) {
        const end = match.index!;
        if (!(trailingCR && end === 0 && match[0] === '\n')) {
          checkLength(pending.length + end - start);
          line(pending + text.slice(start, end));
          pending = '';
        }
        start = end + match[0].length;
      }
      if (text.length) trailingCR = text.endsWith('\r');
      checkLength(pending.length + text.length - start);
      pending += text.slice(start);
      if (done) break;
    }
    if (incomplete) throw incomplete;
    // Some OpenAI-compatible gateways send only [DONE]; Anthropic must close the
    // message and report why it ended.
    // EOF is not an event boundary. An unfinished data field must not certify success.
    const unflushed = data.length > 0 || pending.startsWith('data:');
    if (unflushed || (protocol === 'openai' ? !doneFrame && !completed : !doneFrame || !completed)) {
      throw new ProviderError('模型回复未收到完整的正常结束标记。可检查网络或尝试关闭流式输出。', 502, { kind: 'connection' });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw incomplete ?? error;
  } finally {
    reader.releaseLock();
  }
}

function reasoningPayload(provider: ProviderInput, model: string, effort?: string): Record<string, unknown> {
  if (!effort) return {};
  const configured = suppliedReasoning(provider, model);
  const format = configured ? configured.format : officialDeepSeek(provider) ? 'deepseek' : provider.protocol;
  if (configured && !configured.levels.includes(effort)) {
    throw new ProviderError('此模型的接口设置未启用所选思考档位。', 422, { kind: 'response' });
  }
  const off = effort === 'off' || effort === 'none';
  if (format === 'toggle') return { enable_thinking: !off };
  if (format === 'deepseek') {
    const thinking = { type: off ? 'disabled' : 'enabled' };
    return off ? { thinking } : provider.protocol === 'anthropic' ? { thinking, output_config: { effort } } :
      { thinking, reasoning_effort: effort };
  }
  if (format === 'anthropic') return off ? { thinking: { type: 'disabled' } } : { output_config: { effort } };
  return { reasoning_effort: off ? 'none' : effort };
}

function requestCompletion(provider: ProviderInput, model: string, prompt: string, signal: AbortSignal, cap = provider.maxOutputTokens,
  effort?: string, collectUsage = false, dispatcher?: CompletionDispatcher) {
  const anthropic = provider.protocol === 'anthropic';
  return request(provider, anthropic ? '/messages' : '/chat/completions', signal, {
    model, messages: [{ role: 'user', content: prompt }], stream: provider.streaming !== false,
    ...(!anthropic && collectUsage && provider.streaming !== false && new URL(provider.baseUrl).origin === 'https://api.openai.com'
      ? {stream_options:{include_usage:true}} : {}),
    ...(cap || anthropic ? { max_tokens: cap ?? 8192 } : {}),
    ...reasoningPayload(provider, model, effort),
  }, dispatcher);
}

export async function testProviderReply(provider: ProviderInput) {
  if (!provider.model) throw new ProviderError('请先选择要测试的模型。');
  // Use a bounded public prompt and a fixed, separate timeout for a user-requested check.
  const started = Date.now();
  const signal = AbortSignal.timeout(45_000);
  try {
    const response = await requestCompletion(provider, provider.model, '请直接回复 OK。', signal, 256);
    let output = '';
    await readReply(response, provider.protocol, (text) => {
      if (output.length + text.length > 2048) throw new ProviderError('试运行回复超出预期长度。');
      output += text;
    });
    if (!output.trim()) throw new ProviderError('试运行未收到可读正文。', 502);
    return { model: provider.model, timeMs: Date.now() - started, requestId: requestId(response) };
  } catch (error) {
    if (signal.aborted) throw new ProviderError('短回复检查在 45 秒后超时。', 504);
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('短回复连接中断。可检查网络或尝试关闭流式输出。', 502, { kind: 'connection' });
  }
}

export class HttpModelRunner implements AgentRunner {
  private readonly active = new Map<string, { abort: AbortController; settled: Promise<void> }>();
  constructor(private readonly providers: Pick<ModelProviders, 'get' | 'resolveProvider'>) {}

  async run(job: AgentRunRequest, onChunk: (chunk: string) => void): Promise<AgentRunResult> {
    const stored = this.providers.get(job.agentId);
    const model = job.model || stored?.model;
    if (!stored || !model) return { ok: false, exitCode: null, output: '', error: '请先在模型接口选择模型。' };
    const abort = new AbortController();
    const timeout = AbortSignal.timeout(job.timeoutMs);
    const signal = AbortSignal.any([abort.signal, timeout, ...(job.signal ? [job.signal] : [])]);
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    const key = activeKey(job.runId, job.nodeId);
    this.active.set(key, { abort, settled });
    let output = '';
    let upstreamRequestId: string | undefined;
    const transport = completionTransport();
    try {
      const provider = await this.providers.resolveProvider(job.agentId);
      if (!provider) throw new ProviderError('未找到模型接口。', 404);
      signal.throwIfAborted();
      const response = await requestCompletion(provider, model, job.stdin ?? job.prompt ?? '', signal, undefined, job.reasoningEffort, Boolean(job.onUsage), transport.dispatcher);
      upstreamRequestId = requestId(response);
      await readReply(response, provider.protocol, (part) => {
        if (output.length + part.length > 280_000) throw new ProviderError('模型答复过长，请缩小议题后重试。');
        output += part;
        onChunk(part);
      }, job.onUsage);
      signal.throwIfAborted();
      return output.trim() ? { ok: true, exitCode: 0, output } : { ok: false, exitCode: 1, output, error: '模型没有返回正文。' };
    } catch (error) {
      const cancelled = abort.signal.aborted || Boolean(job.signal?.aborted);
      const timedOut = timeout.aborted && !cancelled;
      const diagnostic: Diagnostic | undefined = cancelled ? undefined : timedOut ? { kind: 'timeout', timeoutSource: 'overall', limitMs: job.timeoutMs } :
        error instanceof ProviderError ? error.diagnostic ?? { kind: 'response' } : { kind: 'connection' };
      return { ok: false, exitCode: null, output, cancelled, timedOut,
        diagnostic: diagnostic && { ...diagnostic, requestId: diagnostic.requestId ?? upstreamRequestId },
        error: cancelled ? '已中断。' : timedOut ? `本机调用已达到 ${Math.ceil(job.timeoutMs / 1000)} 秒时限。可在模型接口设置调整单次时限，或缩短输入。` :
          error instanceof ProviderError ? error.message : '模型回复连接中断。可检查网络或尝试关闭流式输出。' };
    } finally {
      await transport.close().catch(() => {});
      if (this.active.get(key)?.abort === abort) this.active.delete(key);
      settle();
    }
  }

  async cancel(target: AgentCancelRequest): Promise<number> {
    const slots = [...this.active].filter(([key]) => target.nodeId === undefined
      ? belongsToRun(key, target.runId) : key === activeKey(target.runId, target.nodeId));
    for (const [, slot] of slots) slot.abort.abort();
    await Promise.all(slots.map(([, slot]) => slot.settled));
    return slots.length;
  }
}
