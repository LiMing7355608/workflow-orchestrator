import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { findAgent, type AgentProfile, type AgentRunner, type OrchestratorEvent } from '@orchestrator/core';
import { z } from 'zod';
import {visibleToExecution} from './diff-comments.js';
import { isDialogueAgent, sessionControls } from './session-controls.js';
import type { RunStore } from './store.js';
import { runTextTurn, supportsModel } from './text-turn.js';
import { TempDirWorkspace } from './workspace.js';

type Params = { id: string; nodeId: string };
type Turn = { id: string; controller: AbortController; done: Promise<unknown>; runId: string; agentId?: string };
const bodySchema = z.object({ expectedAgentId: z.string().min(1).max(160).optional(), text: z.string().trim().min(1).max(8000), applyOnNextRun: z.boolean().optional() });

interface Options {
  store: RunStore;
  runner: AgentRunner;
  getCatalog: () => AgentProfile[];
  scratchRoot: string;
  simulated?: boolean;
  isDeleting: (runId: string) => boolean;
  getDetails: (runId: string) => unknown;
}

export function registerNodeDialogueRoutes(app: FastifyInstance, options: Options) {
  const { store, runner } = options;
  const turns = new Map<string, Turn>();
  const workspace = new TempDirWorkspace(join(options.scratchRoot, 'node-dialogue'));
  const route = '/api/runs/:id/nodes/:nodeId/messages';
  const keyOf = ({ id, nodeId }: Params) => id + ':' + nodeId;
  const lookup = ({ id, nodeId }: Params) => store.snapshot.runs[id]?.nodes[nodeId];
  const agentFor = (node: NonNullable<ReturnType<typeof lookup>>) =>
    node.agentId && (node.type === 'implement' || node.type === 'review')
      ? findAgent(node.agentId, options.getCatalog()) : undefined;

  function stopRun(runId: string) {
    for (const turn of turns.values()) if (turn.runId === runId) turn.controller.abort();
  }

  app.get<{ Params: Params }>(route + '/status', async (request, reply) => {
    const node = lookup(request.params);
    if (!node) return reply.code(404).send({ message: '没有找到该节点。' });
    const active = turns.get(keyOf(request.params));
    const agent = agentFor(node);
    return {
      agentId: agent?.id,
      pending: !!active,
      capabilities: sessionControls({ surface: 'node', node, agent, pending: !!active, active,
        simulated: options.simulated }),
    };
  });
  app.post<{ Params: Params }>(route + '/stop', async (request, reply) => {
    if (!lookup(request.params)) return reply.code(404).send({ message: '没有找到该节点。' });
    const turn = turns.get(keyOf(request.params));
    const body = request.body as { expectedAgentId?: string; turnId?: string } | null;
    const expected = body?.expectedAgentId;
    if (body?.turnId && body.turnId !== turn?.id) return { ok: true, requested: false };
    if (turn && expected && (expected !== turn.agentId || expected !== lookup(request.params)?.agentId))
      return reply.code(409).send({ message: '当前没有该成员可停止的回复。' });
    const requested = !!turn?.agentId && !turn.controller.signal.aborted;
    if (requested) {
      turn.controller.abort();
      store.bus.publish({ type: 'agent.activity', runId: turn.runId, at: new Date().toISOString() });
    }
    return { ok: true, requested };
  });

  app.post<{ Params: Params }>(route, async (request, reply) => {
    const { id: runId, nodeId } = request.params;
    const run = store.snapshot.runs[runId];
    const node = lookup(request.params);
    if (!run || !node) return reply.code(404).send({ message: '没有找到该节点。' });
    const body = bodySchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ message: '请输入 1 至 8000 个字符。' });
    if (body.data.expectedAgentId && (body.data.expectedAgentId !== node.agentId || (node.type !== 'implement' && node.type !== 'review')))
      return reply.code(409).send({message:'成员绑定已改变，请重新打开对话。'});
    const key = keyOf(request.params);
    if (turns.has(key) || options.isDeleting(runId)) {
      return reply.code(409).send({ message: '节点对话正在处理，请先停止当前回复或稍等。' });
    }
    const controller = new AbortController();
    const workId = 'dialogue-' + randomUUID();
    const text = body.data.text;
    const attachToNextRun = body.data.applyOnNextRun === true && (node.type === 'implement' || node.type === 'review');
    const emit = (role: 'user' | 'agent', content: string, dialogueOnly = true) => store.emit({
      type: 'node.message', runId, nodeId, at: new Date().toISOString(), role, text: content,
      ...(dialogueOnly ? { dialogueOnly: true } : {}),
    } as OrchestratorEvent);
    const history = store.eventsForRun(runId).filter(e=>visibleToExecution(e,run)).flatMap((event) =>
      event.type === 'node.message' && event.nodeId === nodeId
        ? [{ role: event.role, text: event.text.slice(0, 2000) }] : []).slice(-12);
    const agent = agentFor(node);
    if (body.data.expectedAgentId && !isDialogueAgent(agent))
      return reply.code(409).send({message:'该成员当前不可用。'});
    const role = node.type === 'implement' || node.type === 'review' ? node.type : undefined;
    const configured = role === 'implement' ? run.implementAgentId : run.reviewAgentId;
    const model = role && agent && supportsModel(agent)
      ? (agent.id === configured ? run.roleModels?.[role] : undefined) ?? agent.defaultModel : undefined;

    const done = Promise.resolve().then(async () => {
      let prepared = false;
      try {
        await emit('user', text, !attachToNextRun);
        if (!role) {
          await emit('agent', node.type === 'approval'
            ? '系统说明：这是人工审批节点，没有独立模型。这条留言已记录，不会替你执行审批。'
            : '系统说明：这是编排节点，没有独立模型。这条留言已记录，不会触发合并或更改任务。');
          return;
        }
        if (!isDialogueAgent(agent)) {
          await emit('agent', attachToNextRun
            ? '当前没有可用的节点 Agent；这条留言将在下次执行时提供给节点。'
            : '当前没有可用的节点 Agent，留言已记录。');
          return;
        }
        const cwd = await workspace.prepare(runId, workId);
        prepared = true;
        controller.signal.throwIfAborted();
        const prompt = [
          'WORKFLOW_NODE_DIALOGUE',
          '你是此节点负责角色。仅用中文回答当前问题，依据下列上下文；不足就说明。不调用工具、不修改文件，不批准、不合并，不执行任务，也不提供私有推理过程。需要操作时请建议用户通过界面操作。',
          JSON.stringify({ goal: run.goal.slice(0, 8000), node: { title: node.title, description: node.description.slice(0, 4000), dependsOn: node.dependsOn }, history, question: text }),
        ].join('\n');
        const responses = await runTextTurn(runner, agent, { runId, nodeId: workId, cwd, model, prompt, signal: controller.signal });
        controller.signal.throwIfAborted();
        const response = responses.find((value) => value.trim())?.trim();
        await emit('agent', response?.slice(0, 24000) || '模型未返回可显示的答复。');
      } catch (error) {
        app.log.warn({ runId, nodeId, error: (error as Error).name }, '节点对话中断');
        await emit('agent', controller.signal.aborted ? '本次节点对话已停止。' : '节点 Agent 未完成答复，请检查客户端后重试。');
      } finally {
        if (prepared) await workspace.release(runId, workId).catch(() => {});
        turns.delete(key);
        store.bus.publish({ type: 'agent.activity', runId, at: new Date().toISOString() });
      }
    });
    turns.set(key, { id: workId, controller, done, runId, agentId: isDialogueAgent(agent) ? agent.id : undefined });
    store.bus.publish({ type: 'agent.activity', runId, at: new Date().toISOString() });
    await done;
    return { ok: true, run: options.getDetails(runId) };
  });
  app.addHook('preClose', async () => {
    for (const turn of turns.values()) turn.controller.abort();
  });
  return { pendingForRun: (id: string) => [...turns.values()].some((turn) => turn.runId === id), stopRun };
}
