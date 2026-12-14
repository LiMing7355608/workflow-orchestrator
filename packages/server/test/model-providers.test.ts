import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';
import { HttpModelRunner, ModelProviders } from '../src/model-providers.js';

it('接入两种模型接口，密钥只用于同一服务，模型选择随请求生效', async () => {
  const data = await mkdtemp(join(tmpdir(), 'workflow-provider-'));
  const server = createServer(async (request, response) => {
    const anthropic = request.url?.startsWith('/anthropic');
    const key = anthropic ? request.headers['x-api-key'] : request.headers.authorization;
    if (key !== (anthropic ? 'local-fixture-key' : 'Bearer local-fixture-key')) {
      response.writeHead(401).end();
      return;
    }
    if (request.method === 'GET' && request.url?.startsWith('/without-directory')) {
      response.writeHead(404).end();
      return;
    }
    if (request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'local-latest' }] }));
      return;
    }
    const parts = [];
    for await (const buffer of request) parts.push(buffer);
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
    const suffix = body.reasoning_effort ?? (body.thinking?.type === 'disabled' ? 'off' : undefined) ?? body.output_config?.effort;
    const output = body.model + ' · ' + body.messages[0].content + (suffix ? ' · ' + suffix : '');
    if (anthropic) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ type:'message', stop_reason:'end_turn', model:body.model, usage:{input_tokens:4,output_tokens:3,cache_read_input_tokens:2}, content: [{ type: 'text', text: output }] }));
    } else {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: ' + JSON.stringify({ choices: [{ delta: { content: output.slice(0, 5) } }] }) + '\r\n\r\n');
      response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: output.slice(5) } }] }) + '\r\n\r\ndata: [DONE]\r\n\r\n');
    }
  });
  const bound = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await bound;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback address');
  const base = 'http://127.0.0.1:' + address.port;
  let context: AppContext | undefined;
  try {
    context = await buildApp({ logPath: join(data, 'events.jsonl'), logger: false, catalog: [] });
    const api = context.app;
    const save = (payload: object) => api.inject({ method: 'POST', url: '/api/model-providers', payload });
    for (const protocol of ['openai', 'anthropic'] as const) {
      const baseUrl = base + (protocol === 'openai' ? '/v1' : '/anthropic/v1');
      const response = await save({ label: protocol, protocol, baseUrl, apiKey: 'local-fixture-key', model: 'local-default' });
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain('local-fixture-key');
      const id = response.json().at(-1).id;
      expect((await api.inject('/api/agents/' + id + '/models?refresh=true')).json().models).toEqual([{ id: 'local-latest', name: 'local-latest' }]);
      await save({ id, label: '改名', protocol, baseUrl, model: 'local-default' });
      const providers = new ModelProviders(data);
      await providers.load();
      const runner = new HttpModelRunner(providers);
      const chunks: string[] = [];
      const reports: unknown[] = [];
      const result = await runner.run({
        runId: 'spec-1', nodeId: 'turn-1', agentId: id, bin: 'http-model', argv: [],
        cwd: data, policy: 'default', timeoutMs: 3000, stdin: '指定测试正文', model: 'local-latest', onUsage: usage => reports.push(usage),
      }, (chunk) => chunks.push(chunk));
      expect(reports).toEqual(protocol === 'anthropic' ? [{key:'final',source:'http',model:'local-latest',tokens:{input:6,output:3,cacheRead:2,total:9}}] : []);
      expect(result).toMatchObject({ ok: true, output: 'local-latest · 指定测试正文' });
      expect(chunks.join('')).toBe(result.output);
      expect(await save({ id, label: '改地址', protocol, baseUrl: base + '/different', model: 'local-latest' })
        .then((res) => res.json().find((entry: { id: string }) => entry.id === id).hasKey)).toBe(false);
    }
    const { id } = (await save({ label: '无目录的网关', protocol: 'openai', baseUrl: base + '/without-directory/v1',
      apiKey: 'local-fixture-key', model: 'fixed', reasoning: { format: 'deepseek', levels: ['off', 'high'] } })).json().at(-1);
    expect((await api.inject('/api/agents/' + id + '/models')).json()).toMatchObject({ defaultModel: 'fixed', source: '已保存的模型设置',
      models: [{ id: 'fixed', reasoning: { levels: [{ id: 'off' }, { id: 'high' }] } }] });
    const providers = new ModelProviders(data);
    await providers.load();
    const runner = new HttpModelRunner(providers);
    for (const reasoningEffort of ['off', 'high']) {
      expect(await runner.run({ runId: 'spec-1', nodeId: 'turn-2', agentId: id, bin: 'http-model', argv: [],
        cwd: data, policy: 'default', timeoutMs: 3000, stdin: '指定测试正文', reasoningEffort }, () => {}))
        .toMatchObject({ ok: true, output: 'fixed · 指定测试正文 · ' + reasoningEffort });
    }
  } finally {
    await context?.app.close();
    server.closeAllConnections();
    const closed = once(server, 'close');
    server.close();
    await closed;
    await rm(data, { recursive: true, force: true });
  }
}, 15_000);

it('完整读到 SSE 的 HTTP 结束，区分断流与输出截断，非流式设置生效', async () => {
  const data = await mkdtemp(join(tmpdir(), 'workflow-provider-stream-'));
  let naturalEnd = false;
  let prematurelyClosed = false;
  let lastBody: { stream: boolean; max_tokens?: number } | undefined;
  const server = createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts).toString('utf8')) as { model: string; stream: boolean; max_tokens?: number };
    lastBody = body;
    if (!body.stream) {
      response.writeHead(200, { 'Content-Type': 'application/json', 'x-request-id': 'test-json-request' })
        .end(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'x-request-id': 'test-sse-request' });
    response.write('data: {"choices":[{"delta":{"content":"OK"}}]}\n\n');
    if (body.model === 'broken') { response.end(); return; }
    if (body.model === 'limit') {
      response.end('data: {"choices":[{"finish_reason":"length"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    response.on('close', () => { if (!response.writableEnded) prematurelyClosed = true; });
    response.write('data: [DONE]\n\n');
    setTimeout(() => {
      naturalEnd = true;
      response.end('data: {"choices":[],"usage":{"total_tokens":12}}\n\n');
    }, 70);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback address');
  let context: AppContext | undefined;
  try {
    context = await buildApp({ logPath: join(data, 'events.jsonl'), logger: false, catalog: [] });
    const input = { label: '本地接口', protocol: 'openai', baseUrl: 'http://127.0.0.1:' + address.port, model: 'full', timeoutSeconds: 330 };
    const saved = await context.app.inject({ method: 'POST', url: '/api/model-providers', payload: input });
    const id = saved.json()[0].id;
    const providers = new ModelProviders(data);
    await providers.load();
    expect(providers.profiles()[0]?.timeoutMs).toBe(330_000);
    const runner = new HttpModelRunner(providers);
    const usage: unknown[] = [];
    const run = (model: string) => runner.run({ runId: 'meeting-1', nodeId: 'review-1', agentId: id, model,
      bin: 'http-model', argv: [], cwd: data, policy: 'default', timeoutMs: 2000, stdin: '测试', onUsage: value => usage.push(value) }, () => {});
    expect(await run('full')).toMatchObject({ ok: true, output: 'OK' });
    expect(naturalEnd).toBe(true);
    expect(usage).toEqual([{key:'final',source:'http',model:undefined,tokens:{total:12}}]);
    expect(lastBody).not.toHaveProperty('stream_options');
    expect(prematurelyClosed).toBe(false);
    expect(await run('broken')).toMatchObject({ ok: false, diagnostic: { kind: 'connection', requestId: 'test-sse-request' } });
    expect(await run('limit')).toMatchObject({ ok: false, diagnostic: { kind: 'truncated', requestId: 'test-sse-request' } });
    await context.app.inject({ method: 'POST', url: '/api/model-providers', payload: { ...input, id, streaming: false, maxOutputTokens: 512 } });
    await providers.load();
    expect(await run('full')).toMatchObject({ ok: true, output: 'OK' });
    expect(lastBody).toMatchObject({ stream: false, max_tokens: 512 });
    const check = await context.app.inject({ method: 'POST', url: '/api/model-providers/check', payload: { ...input, id, streaming: false } });
    expect(check.statusCode).toBe(200);
    expect(check.json()).toMatchObject({ model: 'full', requestId: 'test-json-request' });
    expect(lastBody).toMatchObject({ stream: false, max_tokens: 256 });
  } finally {
    await context?.app.close();
    server.closeAllConnections();
    const closed = once(server, 'close');
    server.close();
    await closed;
    await rm(data, { recursive: true, force: true });
  }
});

const abnormalTerminations = [
  ['openai', 'length', 'truncated', 'Token 上限'],
  ['openai', 'content_filter', 'response', '过滤'],
  ['openai', 'tool_calls', 'response', '未执行工具'],
  ['openai', 'function_call', 'response', '未执行工具'],
  ['openai', 'unrecognized', 'response', '无法确认'],
  ['anthropic', 'max_tokens', 'truncated', 'Token 上限'],
  ['anthropic', 'tool_use', 'response', '未执行工具'],
  ['anthropic', 'pause_turn', 'response', '未自动续接'],
  ['anthropic', 'refusal', 'response', '拒绝'],
  ['anthropic', 'unrecognized', 'response', '无法确认'],
] as const;

it.each(abnormalTerminations)('不把有正文的异常终态计为成功：%s %s', async (protocol, stop, kind, message) => {
  const anth = protocol === 'anthropic';
  const usage = anth ? { input_tokens: 2, output_tokens: 1 } : { prompt_tokens: 2, completion_tokens: 1 };
  const packet = anth
    ? { type: 'message', stop_reason: stop, content: [{ type: 'text', text: '部分正文' }], usage }
    : { choices: [{ message: { content: '部分正文' }, finish_reason: stop }], usage };
  const text = anth ? { type: 'content_block_delta', delta: { type: 'text_delta', text: '部分正文' } }
    : { choices: [{ delta: { content: '部分正文' } }] };
  const end = anth ? { type: 'message_delta', delta: { stop_reason: stop }, usage }
    : { choices: [{ finish_reason: stop }] };
  const lateUsage = anth ? { type: 'message_delta', usage } : { choices: [], usage };
  const sse = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n';
  for (const streaming of [false, true]) {
    const input = { label: '测试', protocol, baseUrl: 'https://model-fixture.invalid/v1', model: 'sample', streaming };
    const providers = { get: () => ({ id: 'model', ...input }), resolveProvider: async () => input };
    const fetchMock = vi.fn(async () => new Response(streaming
      ? sse(text) + sse(end) + (anth ? sse({ type: 'message_stop' }) : 'data: [DONE]\n\n') + sse(lateUsage)
      : JSON.stringify(packet), { headers: { 'content-type': streaming ? 'text/event-stream' : 'application/json', 'x-request-id':'fixture-abnormal' } }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const reports: unknown[] = [];
      const result = await new HttpModelRunner(providers).run({
        runId: 'fixture', nodeId: 'node', agentId: 'model', bin: 'http-model', argv: [],
        cwd: tmpdir(), policy: 'default', timeoutMs: 3000, stdin: '测试', onUsage: value => reports.push(value),
      }, () => {});
      expect(result).toMatchObject({ ok: false, diagnostic: { kind, requestId: 'fixture-abnormal' }, error: expect.stringContaining(message) });
      expect(result.output).toBe(streaming ? '部分正文' : '');
      expect(reports.at(-1)).toMatchObject({ key: 'final', source: 'http', tokens: { input: 2, output: 1, total: 3 } });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  }
});

it('Anthropic 流只有正常原因和 message_stop 同时可确认才完成', async () => {
  const input = { label: '测试', protocol: 'anthropic' as const, baseUrl: 'https://model-fixture.invalid/v1', model: 'sample', streaming: true };
  const providers = { get: () => ({ id: 'model', ...input }), resolveProvider: async () => input };
  const sse = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n';
  const start = sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'OK' } });
  const ended = sse({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
  const marker = sse({ type: 'message_stop' });
  for (const [epilogue, ok] of [[ended, false], [marker, false], [ended + marker, true]] as const) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(start + epilogue, { headers: { 'content-type': 'text/event-stream' } })));
    try {
      const result = await new HttpModelRunner(providers).run({
        runId: 'fixture', nodeId: 'node', agentId: 'model', bin: 'http-model', argv: [],
        cwd: tmpdir(), policy: 'default', timeoutMs: 3000, stdin: '测试',
      }, () => {});
      expect(result).toMatchObject({ ok, output: 'OK', ...(ok ? {} : { diagnostic: { kind: 'connection' } }) });
    } finally {
      vi.unstubAllGlobals();
    }
  }
});


it('按 SSE 事件而非网络分片读取，兼容 CR、分片 CRLF 和多字节正文，缺少完整结束帧不算成功', async () => {
  const input = { label: '测试', protocol: 'openai' as const, baseUrl: 'https://model-fixture.invalid/v1', model: 'sample', streaming: true };
  const providers = { get: () => ({ id: 'model', ...input }), resolveProvider: async () => input };
  const body = 'data: {"choices":[{"delta":{"content":"核验"}}]}';
  const encoder = new TextEncoder();
  const crlf = encoder.encode('data: {"choices":\r\ndata: [{"delta":{"content":"核验"}}]}\r\n\r\ndata: [DONE]\r\n\r\n');
  const ok = { ok: true, output: '核验' };
  const cases = [
    { chunks: [encoder.encode(body + '\r\rdata: [DONE]\r\r')], expected: ok },
    { chunks: Array.from(crlf, byte => Uint8Array.of(byte)), contentType: 'Text/Event-Stream; charset=utf-8', expected: ok },
    { chunks: [encoder.encode((': ' + 'x'.repeat(1024) + '\n\n').repeat(1024) + body + '\n\ndata: [DONE]\n\n')], expected: ok },
    { chunks: [encoder.encode(body + '\n\ndata: [DONE]\n')], expected: { ok: false, diagnostic: { kind: 'connection' } } },
    { chunks: [encoder.encode('data: ' + 'x'.repeat(1024 * 1024) + '\r\r')], expected: { ok: false, error: expect.stringContaining('过长') } },
  ];
  for (const [i, { chunks, expected, contentType = 'text/event-stream' }] of cases.entries()) {
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { headers: { 'content-type': contentType } })));
    try {
      const parts: string[] = [];
      const result = await new HttpModelRunner(providers).run({
        runId: 'fixture', nodeId: 'node', agentId: 'model', bin: 'http-model', argv: [],
        cwd: tmpdir(), policy: 'default', timeoutMs: 3000, stdin: '测试',
      }, part => parts.push(part));
      expect(result, 'fixture ' + i).toMatchObject(expected);
      expect(parts.join('')).toBe(result.output);
    } finally { vi.unstubAllGlobals(); }
  }
});
