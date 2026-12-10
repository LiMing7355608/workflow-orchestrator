import {expect,it} from 'vitest';
import {checkDelivery,upstreamGateBlock} from '../src/artifact-gate.js';
import {deriveNodeStatus} from '../src/derive.js';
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
