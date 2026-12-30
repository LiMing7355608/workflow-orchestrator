import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {newSupervisorFacts,type OrchestratorEvent,type RunFacts} from '@orchestrator/core';
import {expect,it} from 'vitest';
import {RunStore} from '../src/store.js';
import {appendReceiptAnnotation,correctableReceipts} from '../src/supervisor-annotations.js';
import {buildSupervisorContext,parseSupervisorProposal} from '../src/supervisor-turn.js';
import {SupervisorToolHostBroker} from '../src/supervisor-tools.js';
it('links only a real public receipt from this run, appends once, and replays without changing the failed node or human gate',async()=>{
  const root=await mkdtemp(join(tmpdir(),'supervisor-receipt-note-'));
  const path=join(root,'journal.jsonl'),id='run-note',at='2026-12-30T00:00:00Z';
  const run:RunFacts={id,title:'demo',goal:'demo',workspaceRoot:root,summary:'',createdAt:at,specVersion:'v1',stage:'execute',supervisor:newSupervisorFacts(),
    nodeOrder:['build','approve'],nodes:{build:{id:'build',type:'implement',title:'test',description:'',files:[],dependsOn:[],attempts:0,maxAttempts:3},
    approve:{id:'approve',type:'approval',title:'human',description:'',files:[],dependsOn:['build'],attempts:0,maxAttempts:1}}};
  try {
    const store=await RunStore.open(path);
    const original:OrchestratorEvent={type:'node.failed',runId:id,nodeId:'build',at,reason:'HTTP 429'};
    await store.emit({type:'run.created',runId:id,at,run});
    await store.emit(original);
    const valid=correctableReceipts(id,store.eventsForRun(id))[0]!;
    expect(JSON.parse(buildSupervisorContext(store.snapshot.runs[id]!,store.eventsForRun(id),[]).document).recentReceipts).toContainEqual(valid);
    expect(correctableReceipts('some-other-run',store.eventsForRun(id))).toEqual([]);
    let active=true;const sink:unknown[]=[];
    const host=new SupervisorToolHostBroker({workspaceRoot:root,runId:id,requestId:'same-turn',turnId:'t',appendCorrection:(targetId,note)=>
      appendReceiptAnnotation({events:store.eventsForRun(id),runId:id,requestId:'same-turn',emit:e=>store.emit(e),now:()=>at,active:()=>active,targetId,note})},r=>{sink.push(r)});
    const tool={kind:'tool' as const,tool:'receipt' as const,operation:'append_correction' as const,receiptId:valid.id,note:'本轮仅完成诊断，额度恢复后再试。'};
    expect(parseSupervisorProposal(JSON.stringify({message:'提交补充',tool}))).toMatchObject({tool});
    active=false;expect((await host.execute(tool,new AbortController().signal)).ok).toBe(false);active=true;
    expect((await host.execute({...tool,receiptId:'f'.repeat(64)},new AbortController().signal)).ok).toBe(false);
    expect((await host.execute(tool,new AbortController().signal)).ok).toBe(true);
    expect((await host.execute(tool,new AbortController().signal)).ok).toBe(true);
    expect(JSON.stringify(sink)).not.toContain(tool.note);
    const reloaded=await RunStore.open(path),events=reloaded.eventsForRun(id);
    expect(events.filter(e=>e.type==='node.failed')).toEqual([original]);
    const notes=events.filter(e=>e.type==='orchestrator.message');expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({role:'orchestrator',receiptAnnotation:{targetId:valid.id,targetType:'node.failed',targetAt:at,nodeId:'build'}});
    expect(reloaded.snapshot.runs[id]!.nodes.build?.failureReason).toBe('HTTP 429');
    expect(reloaded.snapshot.runs[id]!.completedAt).toBeUndefined();expect(reloaded.snapshot.approvals).toEqual([]);
  }finally{await rm(root,{recursive:true,force:true});}
});
