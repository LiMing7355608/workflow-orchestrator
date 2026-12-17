import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { localWorkbench } from './published-files.js';
import { projectRunPath } from './project-files.js';
import { runtimeArchive } from './release-contract.js';
import type { RunStore } from './store.js';
import { detectRuntime, type RuntimePlan } from './app-runtime-plan.js';
import { RuntimeSession, type RuntimeStatus } from './app-runtime-session.js';

const pin = z.object({
  revision: z.string().uuid(),
  commit: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
});
const approve = pin.extend({ approved: z.literal(true) }).strict();
const selected = z.object({ sessionId: z.string().uuid() }).strict();
const restart = approve.extend(selected.shape);
const path = '/api/runs/:id/app-runtime';
const stale = '交付版本或预览会话已变化，请重新核对。';
type Route = { Params: { id: string } };

function local(request: FastifyRequest, reply: FastifyReply) {
  reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
  if (localWorkbench(request)) return true;
  reply.code(403).send({ message: '只能从本机工作台管理应用预览。' });
  return false;
}

function current(store: RunStore, id: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) || !Object.hasOwn(store.snapshot.runs, id) ||
      store.wasDeleted(id) || store.isUnavailable(id) || store.recoveryIssue(id)) return;
  const run = store.snapshot.runs[id], root = store.projectWorkspace(id);
  if (!root || !run || run.id !== id) return;
  const node = Object.values(run.nodes).filter(n => n.action === 'merge' && n.finishedAt && n.mergedBranch && !n.failureReason)
    .sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))[0];
  const revision = node?.delivery?.revision, stamp = node?.delivery?.archive;
  const commit = node?.mergeReceipt?.commit ?? stamp?.commit;
  if (!stamp || !commit || !revision || !pin.safeParse({ revision, commit }).success || commit !== stamp.commit) return;
  return { root, stamp, revision, commit, key: JSON.stringify([id, node?.id, root, revision, commit, stamp.digest, stamp.bytes]) };
}

export function registerAppRuntime(app: FastifyInstance, store: RunStore) {
  const sessions = new Map<string, RuntimeSession>();
  const changing = new Set<string>();
  const isRuntimeActive = (id: string) => changing.has(id) || !!sessions.get(id)?.active;
  let closing = false, inspecting = 0;
  const plans = new Map<string, { key: string; expires: number; plan: RuntimeStatus }>();
  app.addHook('onClose', async () => {
    closing = true;
    await Promise.all([...sessions.values()].map(session => session.stop()));
    sessions.clear();
  });

  async function inspect(id: string, reply: FastifyReply, action?: 'start' | 'restart',
    body?: z.infer<typeof approve> & { sessionId?: string }, origin = '') {
    const selection = current(store, id);
    const existing = sessions.get(id);
    if (existing?.active && selection?.key !== existing.key) await existing.stop('交付版本已变更。');
    if (!selection) return reply.code(404).send({ message: '尚无可核验的集成交付包，请先完成集成并生成带摘要的 ZIP。' });
    const { revision, commit, key, stamp, root } = selection;
    function withHistory(plan: RuntimeStatus | (RuntimePlan & { runId: string; revision: string; commit: string })) {
      const latest = sessions.get(id);
      if (latest?.key !== key) return { ...plan, state: 'idle' as const, logs: [] };
      if (latest.active) return latest.status;
      return { ...latest.status, ...plan, state: latest.status.state, logs: latest.status.logs };
    }
    if (!action && existing?.key === key && existing.active) return existing.status;
    const cached = plans.get(id);
    if (!action && cached?.key === key && cached.expires > Date.now()) return withHistory(cached.plan);
    if (action && (revision !== body?.revision || commit !== body.commit)) return reply.code(409).send({ message: stale });
    if (action === 'start' && existing?.active) return reply.code(409).send({ message: '应用已启动，请勿重复操作。' });
    if (action === 'restart' && (!existing || existing.key !== key || existing.status.sessionId !== body?.sessionId || existing.status.state !== 'running'))
      return reply.code(409).send({ message: stale });
    if (inspecting >= 3) return reply.code(429).send({ message: '正在核对其他应用，请稍后刷新。' });
    inspecting++;
    try {
      const bytes = await runtimeArchive(await projectRunPath(root, id, 'output', revision + '.zip'), stamp, commit);
      const recipe = await detectRuntime(bytes);
      const plan = { runId: id, revision, commit, ...recipe.plan };
      const fresh = () => !closing && current(store, id)?.key === key;
      if (!fresh()) return reply.code(409).send({ message: stale });
      if (!action) {
        const idle: RuntimeStatus = { ...plan, state: 'idle', logs: [] };
        if (plans.size >= 24) plans.delete(plans.keys().next().value!);
        plans.set(id, { key, expires: Date.now() + 2500, plan: idle });
        return withHistory(plan);
      }
      if (plan.blockers.length) return reply.code(422).send({ message: plan.blockers[0] });
      if (existing?.active) await existing.stop();
      if (!fresh()) return reply.code(409).send({ message: stale });
      if ([...sessions.values()].filter(session => session.active).length >= 3)
        return reply.code(409).send({ message: '同时最多运行三个应用，请先停止其他预览。' });
      if (sessions.size >= 24) {
        const oldest = [...sessions.entries()].find(([, session]) => !session.active);
        if (oldest) sessions.delete(oldest[0]);
      }
      const session = new RuntimeSession(plan, key);
      sessions.set(id, session);
      session.start(recipe, bytes, origin, fresh);
      return reply.code(202).send({ ...session.status, logs: [...session.status.logs] });
    } catch {
      return reply.code(409).send({ message: '交付包缺失、超出预览限制或与集成版本摘要不一致，请核验后重试。' });
    } finally { inspecting--; }
  }

  app.get<Route>(path, async (request, reply) => {
    if (!local(request, reply)) return;
    return inspect(request.params.id, reply);
  });

  for (const action of ['start', 'restart', 'stop'] as const) {
    app.post<Route>(path + '/' + action, async (request, reply) => {
      if (!local(request, reply)) return;
      const { id } = request.params;
      if (changing.has(id) || closing) return reply.code(409).send({ message: '正在处理上一次操作，请稍候。' });
      changing.add(id);
      try {
        if (action === 'stop') {
          const data = selected.safeParse(request.body), session = sessions.get(id);
          if (!data.success || !session || session.status.sessionId !== data.data.sessionId)
            return reply.code(409).send({ message: stale });
          await session.stop();
          return session.status;
        }
        const data = (action === 'restart' ? restart : approve).safeParse(request.body);
        if (!data.success) return reply.code(400).send({ message: '请先确认项目、交付版本及本机执行授权。' });
        const origin = request.headers.origin || 'http://' + request.headers.host;
        return await inspect(id, reply, action, data.data, origin);
      } finally { changing.delete(id); }
    });
  }

  app.get<Route>(path + '/repair-draft', async (request, reply) => {
    if (!local(request, reply)) return;
    const { id } = request.params;
    const session = sessions.get(id), data = selected.safeParse(request.query);
    if (!session || !data.success || data.data.sessionId !== session.status.sessionId ||
        session.status.state !== 'failed' || session.key !== current(store, id)?.key)
      return reply.code(409).send({ message: stale });
    return { runId: id, sessionId: session.status.sessionId, commit: session.status.commit, goal: session.repairGoal() };
  });

  return { isRuntimeActive };
}
