import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {AgentProfile, AgentRunner, AgentRunRequest, OrchestratorEvent, RunFacts} from '@orchestrator/core';
import type {RunStore} from './store.js';
import {pmOnlyError} from './session-controls.js';
import {activeKey, belongsToRun} from './runner-key.js';

type Sender = NonNullable<Parameters<NonNullable<AgentRunRequest['onInstructionChannel']>>[0]>;
type Status = Awaited<ReturnType<Sender>>;
type Actor = 'user'|'supervisor';
type Capability = 'negotiated'|'unsupported';
type Active = {attemptId:string;agentId:string;ready:boolean;unsupported:boolean};
type Slot = {attemptId:string;agentId:string;closed:AbortController;sender?:Sender;nativeEnded?:boolean;unsupported:boolean};
type InstructionEvent = {type:'attempt.instruction';runId:string;nodeId:string;at:string;actor:Actor;requestId:string;
  attemptId:string;status:Status|'pending';fingerprint:string};
export type InstructionReceipt = Pick<InstructionEvent,'at'|'actor'|'requestId'|'attemptId'> & {status:Status};

export function instructionCapability(profile?: Pick<AgentProfile,'transport'>): Capability {
  // The installed adapter might receive JSON-RPC method-not-found. OpenCode's one-shot
  // launcher has no handle pinned to the active execution; a resumable session is NOT one.
  return profile?.transport === 'codex-app-server' ? 'negotiated' : 'unsupported';
}

export class AttemptChannels {
  private active = new Map<string,Slot>();
  constructor(private readonly timeoutMs = 3_000) {}
  inspect(runId:string,nodeId:string): Active|null {
    const s=this.active.get(activeKey(runId,nodeId));
    return s && !s.nativeEnded && !s.closed.signal.aborted
      ? {attemptId:s.attemptId,agentId:s.agentId,ready:!!s.sender && !s.unsupported,unsupported:s.unsupported} : null;
  }
  wrap(inner:AgentRunner):AgentRunner {
    return {
      cancel: async req => {
        for (const [key,s] of this.active) {
          if (req.nodeId ? key===activeKey(req.runId,req.nodeId) : belongsToRun(key,req.runId)) s.closed.abort();
        }
        return await inner.cancel?.(req) ?? 0;
      },
      run: async (req,chunk) => {
        if (!req.instructionAttemptId || req.signal?.aborted) return inner.run(req,chunk);
        const key=activeKey(req.runId,req.nodeId);
        const slot:Slot={attemptId:req.instructionAttemptId,agentId:req.agentId,closed:new AbortController(),unsupported:false};
        this.active.get(key)?.closed.abort();
        this.active.set(key,slot);
        const stop=()=>slot.closed.abort();
        req.signal?.addEventListener('abort',stop,{once:true});
        try {
          return await inner.run({...req,onInstructionChannel:sender=>{
            if (slot.closed.signal.aborted || slot.nativeEnded || this.active.get(key)!==slot) return;
            if (!sender) slot.nativeEnded=true;
            slot.sender=sender;
          }},chunk);
        } finally {
          req.signal?.removeEventListener('abort',stop);
          stop();
          if(this.active.get(key)===slot)this.active.delete(key);
        }
      },
    };
  }
  async deliver(runId:string,nodeId:string,attemptId:string,text:string,capability:Capability):Promise<Status>{
    const key=activeKey(runId,nodeId),slot=this.active.get(key);
    if(!slot || slot.nativeEnded || slot.closed.signal.aborted || slot.attemptId!==attemptId)return 'expired';
    if(capability==='unsupported'||slot.unsupported)return 'unsupported';
    if(!slot.sender)return 'unconfirmed';
    const signal=AbortSignal.any([slot.closed.signal,AbortSignal.timeout(this.timeoutMs)]);
    let stop!:()=>void;
    const stopped=new Promise<'unconfirmed'>(resolve=>{stop=()=>resolve('unconfirmed');signal.addEventListener('abort',stop,{once:true});});
    try {
      const result=await Promise.race([slot.sender(text,signal),stopped]);
      if(slot!==this.active.get(key)||signal.aborted)return 'unconfirmed';
      if(result==='unsupported')slot.unsupported=true;
      return result;
    } catch {return 'unconfirmed';}
    finally {signal.removeEventListener('abort',stop);}
  }
}

const input=z.object({attemptId:z.string().uuid(),requestId:z.string().uuid(),text:z.string().trim().min(1).max(4000)}).strict();
const fail=(statusCode:number,code:string,message:string)=>Object.assign(new Error(message),{statusCode,code});
const nodeFacts=(run:RunFacts|undefined,id:string)=>run && Object.hasOwn(run.nodes,id) ?run.nodes[id]:undefined;
type Lookup = {runId:string;nodeId:string};
type Request = Lookup & z.infer<typeof input>;
type Store = Pick<RunStore,'snapshot'|'eventsForRun'|'emit'|'recoveryIssue'>;
type Deps = {store:Store;channels:AttemptChannels;now:()=>string;resolveProfile:(agentId:string)=>AgentProfile|undefined;real:boolean};
function history(events:readonly (OrchestratorEvent|InstructionEvent)[]):InstructionEvent[]{
  return events.filter((e):e is InstructionEvent=>e.type==='attempt.instruction');
}
const receipt=(r:InstructionEvent):InstructionReceipt=>({
  at:r.at,actor:r.actor,attemptId:r.attemptId,requestId:r.requestId,
  // An orphaned reservation (e.g., a crash after send) is never evidence of delivery.
  status:r.status==='pending'?'unconfirmed':r.status,
});

export function registerAttemptRoutes(app:FastifyInstance,{store,channels,now,resolveProfile,real}:Deps){
  const jobs=new Map<string,{fingerprint:string;result:Promise<InstructionReceipt>}>();
  function inspect({runId,nodeId}:Lookup){
    const run=store.snapshot.runs[runId],node=nodeFacts(run,nodeId);
    if(!run||!node)throw fail(404,'node_not_found','该节点不存在。');
    const enabled=!!run?.supervisor;
    const active=enabled && !run.pausedAt && !run.completedAt && !node.finishedAt && !node.interruptedAt && !node.failureReason &&
      !store.recoveryIssue(runId) ?channels.inspect(runId,nodeId):null;
    const agent=active?.agentId ?? node.agentId ?? (node.type==='implement'?run.implementAgentId:node.type==='review'?run.reviewAgentId:undefined);
    const capability:Capability=enabled && real && agent && !active?.unsupported ?instructionCapability(resolveProfile(agent)):'unsupported';
    const dedup=new Map<string,InstructionReceipt>();
    for(const r of history(store.eventsForRun(runId)))if(r.nodeId===nodeId)dedup.set(r.actor+':'+r.requestId,receipt(r));
    return {capability,active:active?{attemptId:active.attemptId,agentId:active.agentId,ready:active.ready && capability!=='unsupported'}:null,
      receipts:[...dedup.values()].reverse().slice(0,50)};
  }
  function allowed(runId:string,nodeId:string){
    const run=store.snapshot.runs[runId],node=nodeFacts(run,nodeId);
    if(!run||!node)throw fail(404,'node_not_found','该节点不存在。');
    if(!run.supervisor)throw fail(409,'supervisor_disabled','本轮未启用监督。');
    if(run.pausedAt||store.recoveryIssue(runId))throw fail(409,'run_paused','运行暂停或等待恢复核验，未追加指令。');
  }
  function send(request:Request,actor:'supervisor'):Promise<InstructionReceipt>{
    const {runId,nodeId}=request;
    const parsed=input.safeParse({attemptId:request.attemptId,requestId:request.requestId,text:request.text});
    if(!parsed.success)throw fail(400,'invalid_instruction','追加指令需要当前尝试、有效请求 ID 和 1–4000 字正文。');
    const {text}=parsed.data,attemptId=parsed.data.attemptId.toLowerCase(),requestId=parsed.data.requestId.toLowerCase();
    const fingerprint=createHash('sha256').update(JSON.stringify([runId,nodeId,attemptId,actor,text])).digest('hex');
    const key=JSON.stringify([runId,actor,requestId]);
    const conflict=()=>fail(409,'request_id_conflict','该请求 ID 已用于另一条指令。');
    const job=jobs.get(key);
    if(job){if(job.fingerprint!==fingerprint)throw conflict();return job.result;}
    const result=Promise.resolve().then(async()=>{
      if(!nodeFacts(store.snapshot.runs[runId],nodeId))throw fail(404,'node_not_found','该节点不存在。');
      const prior=history(store.eventsForRun(runId)).reverse().find(e=>e.actor===actor && e.requestId===requestId);
      if(prior){if(prior.fingerprint!==fingerprint)throw conflict();return receipt(prior);}
      allowed(runId,nodeId);
      const persist=async(status:InstructionEvent['status'])=>{
        const e:InstructionEvent={type:'attempt.instruction',runId,nodeId,attemptId,requestId,actor,fingerprint,at:now(),status};
        await store.emit(e);return receipt(e);
      };
      // Write-ahead before any external effect. Retrying a pending record never resends.
      await persist('pending');
      const view=inspect({runId,nodeId});
      const status=view.active?.attemptId===attemptId
        ?await channels.deliver(runId,nodeId,attemptId,text,view.capability):'expired';
      return persist(status);
    });
    jobs.set(key,{fingerprint,result});
    void result.finally(()=>{if(jobs.get(key)?.result===result)jobs.delete(key);}).catch(()=>{});
    return result;
  }
  type Params={id:string;nodeId:string};
  const route='/api/runs/:id/nodes/:nodeId/instructions';
  app.get<{Params:Params}>(route,(req,reply)=>{
    reply.header('Cache-Control','no-store');return inspect({runId:req.params.id,nodeId:req.params.nodeId});
  });
  // Human clients see receipts, but only the dispatcher's private capability can steer a worker.
  app.post<{Params:Params}>(route,(req,reply)=>{
    if(!nodeFacts(store.snapshot.runs[req.params.id],req.params.nodeId))return reply.code(404).send({error:'node_not_found'});
    return reply.code(409).send(pmOnlyError);
  });
  return {inspect,send};
}
