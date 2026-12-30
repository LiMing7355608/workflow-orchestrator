import { describe, expect, it, vi } from 'vitest';
import { advanceRun, deriveEvents, deriveRunStatus, emptyState, newSupervisorFacts, readyNodes, reduce, replay,
  runNode, runSettlementEvent, supervisedAcceptanceCaseOwners, supervisorNodeLocked, supervisorReceipt, staleMergeSource, retryableFailedNode,
  deliveryEvidenceFor, type AdvanceDeps, type NodeFacts, type OrchestratorEvent, type RunFacts,
  type SupervisorCommandEvent, type SupervisorReceipt } from '../src/index';
import { checkDelivery } from '../src/artifact-gate';

const at = '2026-12-20T00:00:00Z', runId='fixture';
const node=(id:string,data:Partial<NodeFacts>={}):NodeFacts=>({id,title:id,type:'route',description:'',files:[],
  dependsOn:[],attempts:0,maxAttempts:2,...data});
const makeRun=(nodes:NodeFacts[]):RunFacts=>({id:runId,title:'test',goal:'test',summary:'',specVersion:'v1',
  workspaceRoot:'',createdAt:at,frozenAt:at,stage:'execute',nodeOrder:nodes.map(n=>n.id),
  nodes:Object.fromEntries(nodes.map(n=>[n.id,n])),supervisor:newSupervisorFacts()});
const start=(run:RunFacts):OrchestratorEvent=>({runId,at,type:'run.created',run});
function command(kind:SupervisorReceipt['kind'], before:number, ids:string[],
  fields:Partial<SupervisorCommandEvent>={},override:Partial<SupervisorReceipt>={}):SupervisorCommandEvent {
  return {runId,at,type:'supervisor.command',expectedGraphVersion:before,receipt:{
    at,requestId:'req-'+before,fingerprint:'fp-'+before,actor:'user',kind,graphVersion:before+1,
    deliveryVersion:1,nodeIds:ids,...override},...fields};
}
const hold=command('hold',1,['worker'],{holds:{worker:'wait for spec'}});
describe('run-scoped durable supervisor',()=>{
  it('claims exclude a held node but do not block an independent branch; manual path uses the same gate',async()=>{
    const events=[start(makeRun([node('worker'),node('other')])),hold] as OrchestratorEvent[];
    let state=replay(events);
    const deps:AdvanceDeps={getRun:()=>state.runs[runId],emit:async e=>{events.push(e);state=reduce(state,e);},
      runner:{run:vi.fn()},workspaceFor:()=>({prepare:vi.fn(),release:vi.fn()}),resolveAgent:()=>undefined,now:()=>at};
    expect(readyNodes(state.runs[runId]!).map(n=>n.id)).toEqual(['other']);
    expect((await runNode(runId,'worker',deps)).ok).toBe(false);
    const result=await advanceRun(runId,deps);
    expect(result.executed).toEqual(['other']);
    expect(deriveRunStatus(state.runs[runId]!)).toBe('waiting_for_boss');
    await deps.emit(command('release',2,['worker'],{holds:{worker:null}}));
    expect((await advanceRun(runId,deps)).executed).toEqual(['worker']);
    expect(state.runs[runId]!.supervisor!.awaitingConfirmation).toBe(true);
    expect(state.runs[runId]!.completedAt).toBeUndefined();
    expect(replay(events)).toEqual(state);
  });
  it('serializes accepted edits and receipt, refuses stale or partially locked batches and refuses holds after dispatch',()=>{
    const seed=start(makeRun([node('worker'),node('other')]));
    const s=replay([seed,hold]);
    expect(reduce(s,hold)).toBe(s);
    expect(supervisorReceipt(s.runs[runId]!,'user',hold.receipt.requestId)).toEqual(hold.receipt);
    expect(supervisorReceipt(s.runs[runId]!,'pm',hold.receipt.requestId)).toBeUndefined();
    expect(reduce(s,command('hold',1,['other'],{holds:{other:'x'}}))).toBe(s);
    const active=reduce(s,{runId,at,type:'node.started',nodeId:'other'});
    const batch=command('amend',2,['worker','other'],{changes:['worker','other'].map(id=>({
      kind:'update-node',nodeId:id,node:node(id,{title:'replaced'})}))});
    expect(reduce(active,batch)).toBe(active);
    expect(active.runs[runId]!.supervisor!.holds.worker).toBe('wait for spec');
    const accepted=reduce(s,command('amend',2,['worker'],{changes:[{kind:'update-node',nodeId:'worker',node:node('worker',{title:'revised'})}]}));
    expect(accepted.runs[runId]!.nodes.worker!.title).toBe('revised');
    expect(accepted.runs[runId]!.supervisor!.holds).toEqual({});
    const next=reduce(active,{runId,at,type:'node.interrupted',nodeId:'other',reason:'stop'});
    expect(supervisorNodeLocked(next.runs[runId]!,'other')).toBe(true);
  });
  it('preserves previous deliveries, rejects stale versions and agent confirmations; a reset cannot rewrite a release',()=>{
    const run=makeRun([node('v1',{finishedAt:at})]);
    const e1=runSettlementEvent(run,at)!;
    const a=replay([start(run),e1]);
    expect(a.runs[runId]!.supervisor!.deliveries[0]?.nodeIds).toEqual(['v1']);
    expect(reduce(a,{type:'run.completed',runId,at})).toBe(a);
    expect(reduce(a,command('confirm',1,[],{},{actor:'pm'}))).toBe(a);
    const n=node('v2',{dependsOn:['v1']});
    const e2=command('extend',1,['v2'],{changes:[{kind:'add-node',nodeId:'v2',node:n}]},{deliveryVersion:2});
    const b=reduce(a,e2);
    expect(b.runs[runId]!.supervisor?.deliveryVersion).toBe(2);
    expect(reduce(b,e1)).toBe(b);
    expect(reduce(b,{type:'node.reset',runId,at,nodeId:'v1',reason:'stale'})).toBe(b);
    expect(reduce(b,command('confirm',2,[],{},{deliveryVersion:2}))).toBe(b);
    const c=reduce(b,{runId,at,type:'node.completed',nodeId:'v2'});
    const d=reduce(c,runSettlementEvent(c.runs[runId]!,at)!);
    expect(reduce(d,command('confirm',2,[]))).toBe(d); // wrong delivery version
    const final=reduce(d,command('confirm',2,[],{},{deliveryVersion:2}));
    expect(deriveRunStatus(final.runs[runId]!)).toBe('completed');
    expect(final.runs[runId]!.supervisor?.deliveries.map(d=>d.version)).toEqual([1,2]);
  });
  it('safe rescue consumes its budget with reset in the same replay record; conflicts and paused commands do nothing',()=>{
    const base=makeRun([node('n',{startedAt:at,finishedAt:at,failureReason:'adapter unavailable'})]);
    const rescue=command('rescue',1,['n'],{rescueNodeId:'n'},{actor:'pm'});
    const s=replay([start(base),rescue]);
    expect(s.runs[runId]!.nodes.n!.failureReason).toBeUndefined();
    expect(s.runs[runId]!.supervisor!.rescueUsed.n).toBe(true);
    const failed=reduce(s,{type:'node.failed',runId,at,nodeId:'n',reason:'again'});
    expect(reduce(failed,command('rescue',2,['n'],{rescueNodeId:'n'},{actor:'pm'}))).toBe(failed);
    const conflict=replay([start(makeRun([node('n',{failureReason:'uncertain',artifactBytes:9})]))]);
    expect(reduce(conflict,rescue)).toBe(conflict);
    const paused=replay([start(base),{type:'run.paused',runId,at}]);expect(reduce(paused,rescue)).toBe(paused);
  });
  it('distinguishes old inherited input from a real same-version merge conflict',()=>{
    const source=node('exp',{type:'implement',dependsOn:['api'],finishedAt:at,publishedCommit:'e',handoff:{
      version:1,declared:{writeFiles:[],deliverables:[],acceptance:[]},consumedInputs:[{nodeId:'api',commit:'old'}],observed:{publishedCommit:'e'}}});
    const failed=node('join',{type:'implement',startedAt:at,finishedAt:at,dependsOn:['exp'],
      failureReason:'工作区准备失败：无法将上游节点「exp」与「api」汇合：Git 合并冲突文件：api.py'});
    const api=node('api',{type:'implement',finishedAt:at,publishedCommit:'new'});
    expect(staleMergeSource(makeRun([api,source,failed]),'join')).toBe('exp');
    expect(staleMergeSource(makeRun([{...api,publishedCommit:'old'},source,failed]),'join')).toBeUndefined();
    expect(staleMergeSource(makeRun([api,source,{...failed,dependsOn:[]}]),'join')).toBeUndefined();
  });
  it('repairs a complete scope rejection once and preserves previously reviewed siblings',()=>{
    const target=node('n',{type:'implement',startedAt:at,finishedAt:at,files:['src/**'],deliverables:[{path:'src/app'}],
      failureReason:'节点产物保存失败：节点改动超出声明的文件范围：extra.json',
      dispatch:{at,agentId:'opencode',agentLabel:'OpenCode',trigger:'automatic',policy:'accept-edits',modelSource:'role',resumed:true},
      recovery:{revision:'saved',storage:'evidence',files:[{path:'src/app',bytes:3}],fileCount:1,removed:[],recoveryMissing:[]}});
    const saved=node('other',{type:'implement',dependsOn:['n'],finishedAt:at});
    const review=node('gate',{type:'review',dependsOn:['other'],controlEpoch:1,evidenceStale:{nodeIds:['n'],at,reason:'fix'}});
    const repair=command('rescue',1,['n'],{rescueNodeId:'n'},{actor:'pm'});
    const state=replay([start(makeRun([target,saved,review]))]);
    const ok=reduce(state,repair).runs[runId]!;
    expect(ok.supervisor!.rescueUsed.n).toBe(true);
    expect(ok.nodes.n!.failureReason).toBeUndefined();
    expect(ok.nodes.other!.finishedAt).toBe(at);
    expect(ok.nodes.gate!.finishedAt).toBeUndefined();
    for(const nodes of [[target,saved],[{...target,recovery:{...target.recovery!,recoveryMissing:['src/app']}}],[target,saved,{...review,startedAt:at}]]){
      const blocked=replay([start(makeRun(nodes))]);
      expect(reduce(blocked,repair)).toBe(blocked);
    }
  });
  it('clears saved recovery evidence on cleanup reset so a later failed retry can be rescued',()=>{
    const saved={revision:'recovery-1',storage:'evidence' as const,files:[{path:'server/{',bytes:0}],fileCount:1,removed:[]};
    const base=makeRun([node('n',{type:'implement',startedAt:at,finishedAt:at})]);
    const failed=replay([
      start(base),
      {type:'node.recovery.saved',runId,at,nodeId:'n',delivery:saved},
      {type:'node.failed',runId,at,nodeId:'n',reason:'scope mismatch: server/{'},
    ]);
    expect(failed.runs[runId]!.nodes.n!.recovery).toEqual(saved);

    const cleaned=reduce(failed,{type:'node.reset',runId,at,nodeId:'n',reason:'confirmed cleanup'});
    expect(cleaned.runs[runId]!.nodes.n).toMatchObject({failureReason:undefined,recovery:undefined,artifactFiles:undefined});

    // A subsequent attempt fails without producing a recovery snapshot.  The
    // PM rescue command must now pass the same state-machine gate.
    const retried=reduce(cleaned,{type:'node.started',runId,at,nodeId:'n'});
    const failedAgain=reduce(retried,{type:'node.failed',runId,at,nodeId:'n',reason:'adapter unavailable'});
    const rescue=command('rescue',1,['n'],{rescueNodeId:'n'},{actor:'pm'});
    const rescued=reduce(failedAgain,rescue);
    expect(rescued).not.toBe(failedAgain);
    expect(rescued.runs[runId]!.nodes.n!.failureReason).toBeUndefined();
    expect(rescued.runs[runId]!.supervisor!.rescueUsed.n).toBe(true);
  });
  it('rescues with extra instructions and a permitted replacement; never resumes the previous client',()=>{
    const base=makeRun([node('job',{type:'implement',description:'Original contract',agentId:'old',modelSlot:'I1',
      startedAt:at,failureReason:'client offline',nativeSessionId:'old-private',nativeSessionAgentId:'old',lastResumeSessionId:'old-private'})]);
    base.modelGrants={implement:[{agentId:'old',model:'a'},{agentId:'new',model:'b'}],review:[]};
    const original=replay([start(base)]);
    const rescue=(agentId:string,modelSlot:string)=>command('rescue',1,['job'],{rescueNodeId:'job',
      rescueUpdate:{agentId,modelSlot,instructions:'Reuse the original acceptance checks.'}},{actor:'pm'});
    expect(reduce(original,rescue('new','I1'))).toBe(original);
    expect(reduce(original,rescue('outside','I2'))).toBe(original);
    const event=rescue('new','I2'),next=reduce(original,event),job=next.runs[runId]!.nodes.job!;
    expect(job).toMatchObject({agentId:'new',modelSlot:'I2',attempts:1,sessionStartAttempt:1});
    expect(job.description).toContain('Original contract');expect(job.description).toContain(event.rescueUpdate!.instructions);
    expect(job.nativeSessionId).toBeUndefined();expect(job.lastResumeSessionId).toBeUndefined();
    expect(original.runs[runId]!.nodes.job!.nativeSessionId).toBe('old-private');
    const msg=(chunk:string):OrchestratorEvent=>({type:'agent.output',runId,at,nodeId:'job',agentId:'new',kind:'text',chunk});
    const feed=deriveEvents(next.runs[runId]!,[msg('old output'),event,msg('new output'),event]);
    expect(feed.filter(v=>v.nodeId==='job').map(v=>v.message)).toContain('new output');
    expect(feed.map(v=>v.message)).not.toContain('old output');
    expect(replay([start(base),event,event])).toEqual(next);
  });
  it('preserves automatic completion for old journals and explicitly disabled runs',()=>{
    const old=makeRun([node('x',{finishedAt:at})]); delete old.supervisor;
    const settled=runSettlementEvent(old,at)!;
    expect(settled.type).toBe('run.completed');
    expect(deriveRunStatus(reduce(reduce(emptyState(),start(old)),settled).runs[runId]!)).toBe('completed');
  });
  it('rechecks the same frozen case for a new owner without changing v1 evidence',async()=>{
    const path='result.json', field='out', rule={path,field,equals:42,blocking:true,scenario:'correct-output'};
    const producer=(id:string)=>node(id,{type:'implement',files:[path],deliverables:[{path}],finishedAt:at,
      publishedCommit:'a'.repeat(40),delivery:{revision:id,fileCount:1,files:[{path,bytes:12}],removed:[]}});
    const p1=producer('p1'),base=makeRun([p1]);base.artifactGate='nonempty-files-v1';base.acceptanceCases=[rule];
    const read=async()=>({path,field,expected:42,actual:42,status:'passed' as const,reason:'read immutable fixture'});
    p1.verification=await checkDelivery(base,p1,at,p1.publishedCommit,p1.delivery,read);
    expect(deliveryEvidenceFor(base)(p1)).toBe('passed');
    const done=reduce(reduce(emptyState(),start(base)),runSettlementEvent(base,at)!).runs[runId]!;
    const p2=producer('p2');
    expect(supervisedAcceptanceCaseOwners(done,[p1,p2],[rule])).toEqual(['p2']);
    const malformed={...p2,deliverables:[{}]} as typeof p2;
    expect(supervisedAcceptanceCaseOwners(done,[p1,malformed],[rule])).toBeNull();
    const next={...done,nodeOrder:['p1','p2'],nodes:{p1,p2},supervisor:{...done.supervisor!,awaitingConfirmation:false,deliveryVersion:2}};
    expect(deliveryEvidenceFor(next)(p1)).toBe('passed');
    expect(deliveryEvidenceFor(next)(p2)).toBe('unverified');
    p2.verification=await checkDelivery(next,p2,at,p2.publishedCommit,p2.delivery,read);
    expect(deliveryEvidenceFor(next)(p2)).toBe('passed');
    expect(supervisedAcceptanceCaseOwners(next,[p1,p2,producer('duplicate')],[rule])).toBeNull();
  });
});

describe('retryable failed nodes', () => {
  const recovery = { revision: 'r1', storage: 'evidence' as const, files: [{ path: 'server/package.json', bytes: 10 }], fileCount: 1, removed: [] };
  it('keeps a recovery snapshot out of the amend path but allows a host-verified retry', () => {
    const run = makeRun([node('worker', { type: 'implement', startedAt: at, finishedAt: at, failureReason: 'boom', recovery })]);
    expect(retryableFailedNode(run, 'worker')).toBe(false);
    expect(retryableFailedNode(run, 'worker', { allowRecovery: true })).toBe(true);
  });
  it('still refuses published, delivered and unfinished nodes even with allowRecovery', () => {
    const published = makeRun([node('worker', { type: 'implement', finishedAt: at, failureReason: 'boom', recovery, publishedCommit: 'a'.repeat(40) })]);
    expect(retryableFailedNode(published, 'worker', { allowRecovery: true })).toBe(false);
    const delivered = makeRun([node('worker', { type: 'implement', finishedAt: at, failureReason: 'boom', recovery, delivery: recovery })]);
    expect(retryableFailedNode(delivered, 'worker', { allowRecovery: true })).toBe(false);
    const running = makeRun([node('worker', { type: 'implement', startedAt: at, failureReason: 'boom', recovery })]);
    expect(retryableFailedNode(running, 'worker', { allowRecovery: true })).toBe(false);
  });
});
