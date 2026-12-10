import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { AgentProfile, OrchestratorEvent } from '@orchestrator/core';
import type { ArtifactStore } from './artifacts.js';
import type { RunStore } from './store.js';
import { executionSessionResume } from './session-controls.js';

const git = promisify(execFile);
const sha = (s: string | undefined): s is string => !!s && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(s);
type Attempt = { number: number; startedAt: string; finishedAt?: string; agentId?: string; commit?: string;
  scope: 'running'|'published'|'rejected'|'interrupted'|'failed'|'unbound' };
export function journalAttempts(events: readonly OrchestratorEvent[], nodeId: string): Attempt[] {
  const rows: Attempt[] = []; let current: Attempt | undefined;
  for (const e of events) {
    if (!('nodeId' in e) || e.nodeId !== nodeId) continue;
    if (e.type === 'node.started') {
      current = {number: rows.length + 1, startedAt:e.at, agentId:e.dispatch?.agentId, scope:'running'}; rows.push(current);
    } else if (current && current.scope === 'running') {
      if(e.type === 'node.reset') { current.scope='interrupted'; current.finishedAt=e.at; }
      if(e.type === 'node.completed') {
        current.finishedAt=e.at; current.commit=e.publishedCommit; current.scope=sha(e.publishedCommit)?'published':'unbound';
      } else if(e.type==='node.failed' || e.type==='node.interrupted') {
        current.finishedAt=e.at; current.scope=e.type==='node.interrupted'?'interrupted':'failed';
        if(e.type==='node.failed' && sha(e.verification?.commit)) { current.commit=e.verification!.commit; current.scope='rejected'; }
      }
    }
  }
  return rows;
}
type Params = {id:string;nodeId:string;attempt?:string};
export function registerAttemptHistory(app: FastifyInstance, store: RunStore, storageFor:(id:string)=>Promise<ArtifactStore>, agentFor:(id:string)=>AgentProfile|undefined,simulated:boolean) {
  const base = '/api/runs/:id/nodes/:nodeId/attempts';
  const context = (p: Params) => {
    const run = store.snapshot.runs[p.id];
    if (!run || !Object.hasOwn(run.nodes,p.nodeId)) return undefined;
    const node = run.nodes[p.nodeId]!;
    return { run,node,rows:journalAttempts(store.eventsForRun(p.id),p.nodeId) };
  };
  const snapshot = async (p:Params, rows:Attempt[], number:number) => {
    const row=rows.find(r=>r.number===number);
    if (!row || !sha(row.commit)) return;
    const storage=await storageFor(p.id);
    const pinned=await storage.loadAttempt(p.id,p.nodeId,number,row.commit);
    if (pinned) return { row, ...pinned, source:'attempt' as const };
    // Old installations only retained one capture. Never attribute it to two attempts with the same SHA.
    if (rows.filter(r=>r.commit===row.commit).length!==1) return;
    const legacy=await storage.loadComparison(p.id,p.nodeId,row.commit);
    if (legacy?.comparison) return {row,...legacy,source:'legacy-bound' as const};
  };
  app.get<{Params:Params}>(base,async(req,reply)=>{
    const c=context(req.params); if(!c) return reply.code(404).send({error:'node_not_found'});
    const target=c.node.agentId, profile=target ? agentFor(target) : undefined;
    const strategy=simulated?'none':executionSessionResume(profile,c.node);
    return {attempts:c.rows, recovery:{ mode:strategy==='none'?'fresh':'native-eligible',strategy,agentId:target,
      reason:strategy==='handshake'?'已记录当前客户端的会话，需重新握手确认能否续接。':
        strategy==='attempt'?'记录了此客户端的原生会话；服务商仍可能拒绝续接。':'未证实当前客户端可接回同一会话，请新开运行或从已交付版本迭代。'}};
  });
  app.get<{Params:Params}>(base+'/:attempt/diff',async(req,reply)=>{
    const c=context(req.params); if(!c) return reply.code(404).send({error:'node_not_found'});
    const capture=await snapshot(req.params,c.rows,Number(req.params.attempt));
    if (!capture) return reply.code(404).send({error:'bound_capture_unavailable'});
    return {scope:capture.row.scope,source:capture.source,attempt:capture.row.number,comparison:capture.comparison,files:capture.files,diff:capture.diff};
  });
  app.get<{Params:Params;Querystring:{from?:string;to?:string}}>(base+'/compare',async(req,reply)=>{
    const c=context(req.params); if(!c) return reply.code(404).send({error:'node_not_found'});
    const a=Number(req.query.from),b=Number(req.query.to);
    if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<1||b<=a) return reply.code(400).send({error:'select_ordered_attempts'});
    const [from,to]=await Promise.all([snapshot(req.params,c.rows,a),snapshot(req.params,c.rows,b)]);
    const root=store.projectWorkspace(req.params.id);
    if(!root||!from||!to||from.row.scope!=='published'||to.row.scope!=='published'||!from.comparison||!to.comparison)
      return reply.code(409).send({error:'two_published_captures_required'});
    const baseCommit=from.comparison.commit,commit=to.comparison.commit;
    try {
      const opts={cwd:root,encoding:'utf8' as const,windowsHide:true,timeout:12_000,maxBuffer:8*1024*1024};
      const args=['diff','--no-ext-diff','--no-textconv','--no-color'];
      const [patch,names]=await Promise.all([git('git',[...args,baseCommit,commit,'--'],opts),git('git',[...args,'--name-only','-z',baseCommit,commit,'--'],opts)]);
      return {scope:'commit-to-commit',from:a,to:b,comparison:{baseCommit,commit},files:names.stdout.split('\0').filter(Boolean),diff:patch.stdout};
    } catch { return reply.code(409).send({error:'commit_comparison_unavailable'}); }
  });
}
