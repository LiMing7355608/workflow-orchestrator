import { mkdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { AgentProfile } from '@orchestrator/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { listProviderModels, ModelProviders, ProviderError, providerInput, testProviderReply, type ModelDirectory } from './model-providers.js';
import { ownedPath } from './project-files.js';
import { listCliModels } from './cli-models.js';
import { listAcpModels } from './runners/acp.js';
import { NativeNodeRequired } from './probe.js';
import { listPiModels } from './runners/pi.js';
import { listCodexModels } from './runners/codex.js';
import { listClaudeModels } from './runners/claude-sdk.js';

const profileId = z.string().regex(/^provider-[a-f0-9-]{36}$/);
const writeModel = providerInput.extend({ id: profileId.optional() });

export function registerModelRoutes(app: FastifyInstance, providers: ModelProviders, dataRoot: string,
  catalog: () => AgentProfile[], changed: () => void) {
  const cache = new Map<string, { time: number; directory: ModelDirectory }>();
  const requests = new Map<string, Promise<ModelDirectory>>();
  let revision = 0;

  async function respond<T>(reply: FastifyReply, action: () => T | Promise<T>) {
    reply.header('Cache-Control', 'no-store');
    try {
      return await action();
    } catch (error) {
      if (error instanceof ProviderError) return reply.code(error.status).send({ message: error.message, diagnostic: error.diagnostic });
      if (error instanceof NativeNodeRequired) return reply.code(422).send({ message: error.message });
      return reply.code(502).send({ message: '暂时无法读取模型接口，请检查客户端登录、版本或网络。也可以填写模型 ID。' });
    }
  }

  async function modelList(agent: AgentProfile, workspace?: string, selected?: string): Promise<ModelDirectory> {
    if (agent.transport === 'http-model') {
      const provider = await providers.resolveProvider(agent.id);
      if (!provider) throw new ProviderError('未找到模型接口。', 404);
      return listProviderModels(provider);
    }
    if (agent.cliModelCatalog || agent.transport === 'acp' || agent.transport === 'pi-rpc' || agent.transport === 'codex-app-server' || agent.transport === 'claude-sdk') {
      const cwd = workspace ?? await ownedPath(dataRoot, 'model-catalog');
      if (!workspace) await mkdir(cwd, { recursive: true });
      if (agent.cliModelCatalog) return listCliModels(agent, cwd, selected);
      if (agent.transport === 'claude-sdk') return listClaudeModels(cwd, selected);
      if (agent.transport === 'pi-rpc') return listPiModels(agent, cwd, selected);
      return agent.transport === 'acp' ? listAcpModels(agent, cwd, selected) : listCodexModels(agent.launch.bin, cwd);
    }
    return { models: [], checkedAt: new Date().toISOString(), source: '本地客户端',
      message: '当前客户端未提供可读取的模型列表。' };
  }

  function invalidate() {
    revision += 1;
    cache.clear();
    requests.clear();
    changed();
  }

  // Read the same persisted switch as the runtime, without loading credentials
  // or introducing a second enabled flag in model-providers.json.
  function publicDirectory() {
    const switches = new Map(catalog().filter(agent => agent.transport === 'http-model')
      .map(agent => [agent.id, agent.enabled]));
    return providers.list().map(record => ({ ...record, enabled: switches.get(record.id) ?? false }));
  }
  app.get('/api/model-providers', (_request, reply) => respond(reply, publicDirectory));
  app.post('/api/model-providers', (request, reply) => respond(reply, async () => {
    const parsed = writeModel.safeParse(request.body);
    if (!parsed.success) throw new ProviderError('请检查名称、服务地址、密钥或默认模型 ID。', 400);
    const { id, ...input } = parsed.data;
    await providers.save(id, input);
    invalidate();
    return publicDirectory();
  }));
  app.delete<{ Params: { id: string } }>('/api/model-providers/:id', (request, reply) => respond(reply, async () => {
    const parsed = profileId.safeParse(request.params.id);
    if (!parsed.success || !providers.get(parsed.data)) throw new ProviderError('未找到模型接口。', 404);
    await providers.remove(parsed.data);
    invalidate();
    return publicDirectory();
  }));
  app.post('/api/model-providers/discover', (request, reply) => respond(reply, async () => {
    const parsed = writeModel.safeParse(request.body);
    if (!parsed.success) throw new ProviderError('请先检查模型接口配置。', 400);
    const { id, ...input } = parsed.data;
    return listProviderModels(await providers.withStoredKey(id, input));
  }));
  app.post('/api/model-providers/check', (request, reply) => respond(reply, async () => {
    const parsed = writeModel.safeParse(request.body);
    if (!parsed.success) throw new ProviderError('请检查接口配置及所选模型。', 400);
    const { id, ...input } = parsed.data;
    return testProviderReply(await providers.withStoredKey(id, input));
  }));
  async function getDirectory(agent: AgentProfile, requestedRoot?: string, refresh = false, requestedModel?: string) {
      let workspace: string | undefined;
      const workspaceClient = agent.cliModelCatalog === 'opencode' ? 'OpenCode' : agent.id === 'dsh-acp' ? 'DeepSeek' : undefined;
      if (workspaceClient && requestedRoot !== undefined) {
        if (!isAbsolute(requestedRoot)) throw new ProviderError(workspaceClient + ' 工作区必须是可验证的绝对目录。', 409);
        const actual = await realpath(requestedRoot).catch(() => undefined);
        if (!actual || !(await stat(actual).catch(() => undefined))?.isDirectory())
          throw new ProviderError('无法核实 ' + workspaceClient + ' 工作区；不会读取其他目录的授权。', 409);
        workspace = actual;
      }
      const selected = agent.cliModelCatalog === 'opencode' || agent.transport === 'acp' || agent.transport === 'pi-rpc' || agent.cliModelCatalog === 'codebuddy' ||
        agent.transport === 'claude-sdk' ? requestedModel?.slice(0, 512) : undefined;
      const key = JSON.stringify([agent.id, agent.version, workspace, selected]);
      const now = Date.now();
      for (const [cachedKey, entry] of cache) if (now - entry.time >= 120_000) cache.delete(cachedKey);
      const version = revision;
      const previous = cache.get(key);
      if (!refresh && previous) return previous.directory;
      const current = requests.get(key);
      if (current) return current;
      const task = modelList(agent, workspace, selected).then((directory) => {
        if (version === revision) cache.set(key, { time: Date.now(), directory });
        return directory;
      });
      requests.set(key, task);
      try { return await task; }
      finally { if (requests.get(key) === task) requests.delete(key); }
  }

  app.get<{ Params: { id: string }; Querystring: { refresh?: string; workspaceRoot?: string; model?: string } }>('/api/agents/:id/models',
    (request, reply) => respond(reply, () => {
      const agent = catalog().find(({ id }) => id === request.params.id);
      if (!agent || !agent.enabled || agent.availability === 'missing') throw new ProviderError('所选 Agent 当前不可用。', 404);
      return getDirectory(agent, request.query.workspaceRoot?.trim(), (request.query.refresh === 'true'||request.query.refresh === '1'), request.query.model);
    }));
  return getDirectory;
}
