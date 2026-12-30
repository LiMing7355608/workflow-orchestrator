import { conditionalTrialLocked } from './trial-reception.js';
import { verifiedConditionalPreview,planConditionalCandidate } from './conditional-preview.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { localWorkbench } from './published-files.js';
import { projectRunPath,writeAtomic } from './project-files.js';
import { lstat, readFile } from 'node:fs/promises';
import { runtimeArchive } from './release-contract.js';
import type { RunStore } from './store.js';
import { detectRuntime, type RuntimePlan } from './app-runtime-plan.js';
import { preparedRuntime,findPreparedProcess } from './app-runtime-prepared.js';
import { RuntimeSession, type RuntimeStatus } from './app-runtime-session.js';

const pin = z.object({
  revision: z.string().uuid(),
  commit: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
});
const approve = pin.extend({ approved: z.literal(true), connectExistingOnly:z.literal(true).optional(), expectedExistingPid:z.number().int().min(1).max(0x7fffffff).optional() }).strict();
const selected = z.object({ sessionId: z.string().uuid() }).strict();
const restart = approve.extend(selected.shape);
const path = '/api/runs/:id/app-runtime';
const stale = '交付版本或预览会话已变化，请重新核对。';
const binding = z.object({schema:z.literal('workflow-native-preview-binding/v1'),runId:z.string(),revision:z.string().uuid(),
  commit:z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),archiveSha256:z.string().regex(/^[0-9a-f]{64}$/),
  packageFingerprint:z.string().regex(/^[0-9a-f]{64}$/),enabled:z.boolean(),at:z.string()});
async function loadBinding(root:string,id:string){
  try{const file=await projectRunPath(root,id,'native-preview-binding.json'),info=await lstat(file);
    if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.size>4096)return;
    return binding.parse(JSON.parse(await readFile(file,'utf8')));
  }catch{return;}
}
async function saveBinding(root:string,id:string,revision:string,commit:string,archiveSha256:string,packageFingerprint:string,enabled:boolean){
  await writeAtomic(await projectRunPath(root,id,'native-preview-binding.json'),JSON.stringify({
    schema:'workflow-native-preview-binding/v1',runId:id,revision,commit,archiveSha256,packageFingerprint,enabled,at:new Date().toISOString()
  })+'\n');
}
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
  return { root, stamp, revision, commit, generation:run.iteration?.generation??1,
    ...(run.iteration?{parentRunId:run.iteration.parentRunId}:{}),
    key: JSON.stringify([id, node?.id, root, revision, commit, stamp.digest, stamp.bytes]) };
}

async function currentRuntime(store:RunStore,id:string){
 if(!await conditionalTrialLocked(store.projectWorkspace(id),id)){const formal=current(store,id);return formal?{...formal,conditional:false as const}:undefined;}
 const trial=await verifiedConditionalPreview(store,id);if(!trial?.sourceRun||!trial.view.branch)return;
 const branch=trial.view.branch,root=store.projectWorkspace(id),node=Object.values(trial.sourceRun.nodes).find(n=>n.publishedCommit===branch.sourceCommit&&n.delivery?.files.some(f=>f.path.endsWith('/'+trial.view.packageFile)));
 const revision=node?.delivery?.revision,commit=branch.sourceCommit;
 if(!root||!revision||!pin.safeParse({revision,commit}).success)return;
 return {root,revision,commit,stamp:{algorithm:'sha256' as const,digest:trial.view.packageSha256,commit,bytes:trial.view.packageBytes},generation:trial.sourceRun.iteration?.generation??1,parentRunId:trial.sourceRun.iteration?.parentRunId,
   key:JSON.stringify([id,'conditional-local-preview',trial.view.token,revision,commit,trial.view.packageSha256]),conditional:true as const,boundRun:trial.run,zip:trial.trialZip};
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
    const selection = await currentRuntime(store, id);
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
      const conditional=selection.conditional?await planConditionalCandidate(selection.zip,stamp.digest):undefined;
      const bytes=conditional?.files??await runtimeArchive(await projectRunPath(root,id,'output',revision+'.zip'),stamp,commit);
      const recipe=conditional?.recipe??await preparedRuntime(bytes,id,selection)??await detectRuntime(bytes);
      const plan = { runId: id, revision, commit, generation:selection.generation,
        ...(selection.parentRunId?{parentRunId:selection.parentRunId}:{}), ...recipe.plan };
      const fresh = () => !closing && (selection.conditional?store.snapshot.runs[id]===selection.boundRun&&!store.recoveryIssue(id)&&!store.isUnavailable(id):current(store,id)?.key===key);
      if (!fresh()) return reply.code(409).send({ message: stale });
      if (!action) {
        const idle: RuntimeStatus = { ...plan, state: 'idle', logs: [] };
        if (plans.size >= 24) plans.delete(plans.keys().next().value!);
        plans.set(id, { key, expires: Date.now() + 2500, plan: idle });
        const native=recipe.native;
        // A previous explicit 'run' may authorize reconnecting to exactly the
        // same package after reopening the workbench. No script starts from GET.
        if(native && !native.isolateOnly && !plan.blockers.length && !changing.has(id) && [...sessions.values()].filter(s=>s.active).length<3){
          const saved=await loadBinding(root,id);
          if(saved?.enabled && saved.runId===id && saved.revision===revision && saved.commit===commit &&
             saved.archiveSha256===stamp.digest && saved.packageFingerprint===native.fingerprint){
            const process=await findPreparedProcess(native.dir);
            if(process && fresh() && !changing.has(id) && !sessions.get(id)?.active){
              native.attachOnly=process;
              const session=new RuntimeSession(plan,key);sessions.set(id,session);session.start(recipe,bytes,origin,fresh);
              return session.status;
            }
          }
        }
        return withHistory(plan);
      }
      if (plan.blockers.length) return reply.code(422).send({ message: plan.blockers[0] });
      if (body?.expectedExistingPid && !body.connectExistingOnly) return reply.code(400).send({message:'进程预期值仅用于接入现存服务。'});
      if (body?.connectExistingOnly && (!recipe.native||recipe.native.isolateOnly)) return reply.code(409).send({message:'当前交付没有可接入的本机试运行包。'});
      // The plan shown before confirmation pins the exact local package bytes,
      // not just the immutable source archive. Never execute a newly swapped package.
      if (recipe.native && (cached?.key !== key || cached.plan.preparedFingerprint !== recipe.native.fingerprint))
        return reply.code(409).send({message:'本机运行包或发布版本已变化，请先刷新核对再运行。'});
      if (existing?.active) await existing.stop();
      if (!fresh()) return reply.code(409).send({ message: stale });
      if ([...sessions.values()].filter(session => session.active).length >= 3)
        return reply.code(409).send({ message: '同时最多运行三个应用，请先停止其他预览。' });
      if (sessions.size >= 24) {
        const oldest = [...sessions.entries()].find(([, session]) => !session.active);
        if (oldest) sessions.delete(oldest[0]);
      }
      if(recipe.native&&!recipe.native.isolateOnly){
        const native=recipe.native, process=await findPreparedProcess(native.dir);
        if(!fresh())return reply.code(409).send({message:stale});
        if(body?.connectExistingOnly && (!process || (body.expectedExistingPid && process.pid!==body.expectedExistingPid)))
          return reply.code(409).send({message:'预期本机试运行进程已退出或改变；未启动任何新应用。'});
        if(process)native.attachOnly=process;
        else if(!native.python)return reply.code(409).send({message:'原本机试运行进程已退出，且没有可用 Python，请刷新页面。'});
        await saveBinding(root,id,revision,commit,stamp.digest,native.fingerprint,!!process);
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
    return inspect(request.params.id, reply,undefined,undefined,request.headers.origin||'http://'+request.headers.host);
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
          const selection=current(store,id);
          if(selection && session.key===selection.key && session.status.preparedFingerprint)
            await saveBinding(selection.root,id,selection.revision,selection.commit,selection.stamp.digest,session.status.preparedFingerprint,false);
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
