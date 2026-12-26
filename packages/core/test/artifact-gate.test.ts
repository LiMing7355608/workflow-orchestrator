import {expect,it} from 'vitest';
import {checkDelivery,upstreamGateBlock} from '../src/artifact-gate.js';
import {deriveNodeStatus,deriveNodes,deriveProgress} from '../src/derive.js';
import {readyNodes} from '../src/scheduler.js';
import type {NodeFacts,RunFacts} from '../src/types.js';

const commit='a'.repeat(40),at='2026-12-10T01:00:00Z';
const node:NodeFacts={id:'p',type:'implement',title:'产物',description:'',attempts:0,maxAttempts:1,
  dependsOn:[],files:['x'],deliverables:[{path:'x'}]};
const consumer:NodeFacts={...node,id:'next',dependsOn:['p']};
const run:RunFacts={id:'r',workspaceRoot:'/fixture',title:'demo',summary:'',goal:'demo',stage:'execute',createdAt:at,specVersion:'1',nodes:{p:node,next:consumer},nodeOrder:['p','next']};
it('no gate means no invented validation result and does not change historical completion',()=>{
 const old={...node,finishedAt:at};
 expect(deriveNodeStatus(run,old)).toBe('completed'); expect(old.verification).toBeUndefined();
 expect(upstreamGateBlock(run,consumer)).toBeUndefined();
});
it('empty, unavailable and stale evidence cannot satisfy opt-in delivery',async()=>{
 const gated={...run,artifactGate:'nonempty-files-v1' as const};
 expect((await checkDelivery(gated,node,at)).status).toBe('unavailable');
 const manifest={revision:'rev',files:[{path:'x',bytes:0}],fileCount:1,removed:[]};
 expect((await checkDelivery(gated,node,at,commit,manifest)).status).toBe('failed');
 manifest.files[0]!.bytes=1;
 const verification=await checkDelivery(gated,node,at,commit,manifest);
 const done={...node,finishedAt:at,publishedCommit:commit,delivery:manifest,verification};
 expect(deriveNodeStatus(gated,done)).toBe('completed');
 const stale={...done,delivery:{...manifest,revision:'other'}};
 expect(deriveNodeStatus(gated,stale)).toBe('failed');
 expect(upstreamGateBlock({...gated,nodes:{p:stale,next:consumer}},consumer)).toBeTruthy();
});

it('allows the first node of a shared rework wave to start without waiting on downstream roots',()=>{
  const issue:NodeFacts={...node,id:'issue-register',files:['docs/decisions/**'],deliverables:[{path:'docs/decisions/issue-register.md'}],evidenceStale:{
    nodeIds:['issue-register','evidence-pack'],at,reason:'返工审查要求',
  }};
  const evidence:NodeFacts={...node,id:'evidence-pack',dependsOn:['issue-register'],files:['docs/evidence/**'],deliverables:[{path:'docs/evidence/evidence-index.md'}],evidenceStale:issue.evidenceStale};
  const wave:RunFacts={...run,nodes:{'issue-register':issue,'evidence-pack':evidence},nodeOrder:['issue-register','evidence-pack']};
  expect(upstreamGateBlock(wave,issue)).toBeUndefined();
  expect(deriveNodeStatus(wave,issue)).toBe('ready');
  expect(deriveNodeStatus(wave,evidence)).toBe('pending');
});

it('replay, scheduling and final integration require the same itemized proof, not just a green SHA', async () => {
  const gated: RunFacts = { ...run, artifactGate:'nonempty-files-v1', acceptanceCases: [
    { path:'x', field:'/lines', check:'count', equals:2, scenario:'两条记录', blocking:true },
    { path:'x', field:'preview', equals:true, scenario:'建议提供预览', blocking:false },
  ] };
  const review = { ...consumer, type:'review' as const };
  const merge: NodeFacts = { ...consumer, id:'merge', type:'route', action:'merge', dependsOn:[] };
  gated.nodes = { p:node, next:review, merge };
  gated.nodeOrder = ['p','next','merge'];
  const delivery = { revision:'v1', files:[{path:'x',bytes:17}], fileCount:1, removed:[] };
  const verification = await checkDelivery(gated,node,at,commit,delivery,async (_run,_sha,rule) =>
    ({ path:rule.path, field:rule.field, check:rule.check, expected:rule.equals, reason:'fixture',
      ...(rule.check === 'count' ? { status:'passed', actual:2 } as const : {status:'failed', actual:false} as const) }));
  const done: NodeFacts = { ...node, finishedAt:at, publishedCommit:commit, delivery, verification };
  gated.nodes.p = done;
  expect(verification.status).toBe('passed');
  expect(deriveNodeStatus(gated, done)).toBe('completed');
  expect(deriveNodeStatus(gated, review)).toBe('ready');
  expect(upstreamGateBlock(gated, merge)).toBeUndefined();
  expect(readyNodes(gated).map(n => n.id)).toEqual(['next','merge']);
  const [presence, field] = verification.checks;
  const malformed: NodeFacts[] = [
    { ...done, verification:{ ...verification, checks:[] } },
    { ...done, verification:{ ...verification, checks:[presence!] } },
    { ...done, verification:{ ...verification, checks:[presence!,field!,field!] } },
    { ...done, verification:{ ...verification, checks:[presence!,{...field!,check:'sum'}] } },
    { ...done, verification:{ ...verification, checks:[presence!,{...field!,actual:7}] } },
    { ...done, verification:{ ...verification, checks:[presence!,{...field!,status:'failed'}] } },
    { ...done, verification:{ ...verification, checks:[presence!,{...field!,blocking:false}] } },
    { ...done, delivery:{ ...delivery, files:[{path:'x',bytes:18}] } },
    { ...done, delivery:{ ...delivery, files:[...delivery.files,...delivery.files], fileCount:2 } },
    { ...done, delivery:{ ...delivery, removed:['x'] } },
  ];
  for (const invalid of malformed) {
    const replay = { ...gated, nodes:{ ...gated.nodes, p:invalid } };
    expect(deriveNodeStatus(replay, invalid)).toBe('failed');
    expect(deriveNodeStatus(replay, review)).toBe('pending');
    expect(upstreamGateBlock(replay, merge)).toContain('通过证据');
    expect(readyNodes(replay)).toEqual([]);
    expect(deriveNodes(replay, () => undefined).map(n => n.status)).toEqual(['failed','pending','pending']);
    expect(deriveProgress(replay)).toBe(0);
  }
  const ambiguous = { ...gated, nodes:{...gated.nodes, another: { ...node, id:'another',deliverables:[{path:'X'}] }} };
  expect(deriveNodeStatus(ambiguous, done)).toBe('failed');
  expect(readyNodes(gated).map(n => n.id)).toEqual(['next','merge']);
  expect(deriveNodeStatus(gated, done)).toBe('completed');
});

it('rejects a mismatched field response or contradictory manifest before node completion', async () => {
  const gated: RunFacts = { ...run, nodes:{p:node}, artifactGate:'nonempty-files-v1', acceptanceCases:[
    { path:'x', field:'/order', check:'count', equals:2, scenario:'数量', blocking:true },
  ] };
  const delivery = { revision:'v1', files:[{path:'x',bytes:17}], fileCount:1, removed:[] };
  const wrong = await checkDelivery(gated,node,at,commit,delivery,async () =>
    ({ path:'x', field:'/order', check:'sum', expected:2, actual:2, status:'passed', reason:'fixture' }));
  expect(wrong.status).toBe('unavailable');
  expect(wrong.checks.at(-1)).toMatchObject({status:'unavailable',check:'count'});
  expect(await checkDelivery(run,node,at,commit,{...delivery,removed:['x']})).toMatchObject({status:'unavailable'});
  const fixed: RunFacts = { ...gated, acceptanceCases:undefined, artifactExpectation:{nodeId:'p',path:'x',field:'ok',equals:true} };
  const bad = await checkDelivery(fixed,node,at,commit,delivery,async () =>
    ({ path:'x', field:'ok', expected:true, actual:false, status:'passed', reason:'fixture' }));
  expect(bad.status).toBe('unavailable');
});
