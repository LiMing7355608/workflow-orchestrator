import{describe,it,expect}from'vitest';
import{deriveRunStatus,newSupervisorFacts,pausedFinalDeliveryReady,reduce,type NodeFacts,type ProjectState,type RunFacts,type OrchestratorEvent}from'../src/index.js';
import{snapshotDelivery}from'../src/supervision.js';

const at='2026-12-29T08:50:59.310Z',pause='2026-12-29T08:54:47.677Z',later='2026-12-29T09:38:00.000Z',id='paused-release',source='a'.repeat(40),commit='b'.repeat(40),receipt='c'.repeat(64);
function fixture(){
 const input={nodeId:'work',commit:source};
 const base=(id:string,type:NodeFacts['type'],dependsOn:string[]=[]):NodeFacts=>({id,type,title:id,description:'',dependsOn,files:[],attempts:1,maxAttempts:3,startedAt:at,finishedAt:at});
 const work={...base('work','implement'),publishedCommit:source};
 const review={...base('review','review',['work']),verdict:'approved' as const,verifiedInputs:[input],externalReview:{executor:'QA',assignedModel:'mock',verdict:'approved' as const,reviewHead:'d'.repeat(40),receiptId:receipt,at,reportSha256:receipt}};
 const approve={...base('approve','approval',['review']),verifiedInputs:[input]};
 const merge:NodeFacts={...base('merge','route',['approve']),action:'merge',mergedBranch:'run/'+id,mergeReceipt:{merged:['work'],commit},
  delivery:{revision:'12345678-1234-4123-8123-123456789abc',storage:'project',files:[],fileCount:1,removed:[],archive:{algorithm:'sha256',digest:receipt,bytes:123,commit}}};
 const nodes=[work,review,approve,merge];
 const run:RunFacts={id,title:'QA frozen delivery',summary:'',goal:'',workspaceRoot:'/qa',stage:'execute',specVersion:'1',createdAt:at,frozenAt:at,pausedAt:pause,nodeOrder:nodes.map(n=>n.id),nodes:Object.fromEntries(nodes.map(n=>[n.id,n])),supervisor:{...newSupervisorFacts(),graphVersion:6,awaitingConfirmation:true}};
 const approvals=[{id:'qa-approve',runId:id,nodeId:'approve',status:'approved',requestedAt:at,verifiedInputs:[input]} as ProjectState['approvals'][number]];
 run.supervisor!.deliveries=[snapshotDelivery(run,at,approvals)];
 return {run,approvals,state:{runs:{[id]:run},approvals}as ProjectState};
}
const sign=(actor:'user'|'pm'='user',graph=6,version=1):OrchestratorEvent=>({type:'supervisor.command',runId:id,at:later,expectedGraphVersion:graph,receipt:{actor,requestId:'qa-final',fingerprint:receipt,kind:'confirm',graphVersion:graph+1,deliveryVersion:version,at:later,nodeIds:[]}});
describe('paused final delivery acknowledgment',()=>{
 it('accepts only the exact current frozen release and completes without resuming any work',()=>{
  const f=fixture();expect(pausedFinalDeliveryReady(f.run,f.approvals)).toBe(true);
  const next=reduce(f.state,sign());const r=next.runs[id]!;
  expect(r.completedAt).toBe(later);expect(r.pausedAt).toBeUndefined();expect(deriveRunStatus(r)).toBe('completed');
  expect(r.nodes).toEqual(f.run.nodes);expect(r.supervisor?.deliveries).toEqual(f.run.supervisor?.deliveries);
  expect(r.supervisor?.graphVersion).toBe(7);expect(r.supervisor?.receipts).toHaveLength(1);
  expect(reduce(next,sign())).toBe(next);expect(f.run.pausedAt).toBe(pause);
 });
 it.each([
  ['wrong frozen graph',(f:ReturnType<typeof fixture>)=>{f.run.supervisor!.deliveries[0]!.graphVersion=5}],
  ['wrong archived revision',(f:ReturnType<typeof fixture>)=>{f.run.supervisor!.deliveries[0]!.outputs.at(-1)!.revision='changed'}],
  ['stale reviewed inputs',(f:ReturnType<typeof fixture>)=>{f.run.nodes.review!.verifiedInputs=[{nodeId:'work',commit:'e'.repeat(40)}]}],
  ['stale approved inputs',(f:ReturnType<typeof fixture>)=>{f.approvals[0]!.verifiedInputs=[]}],
  ['pending approval',(f:ReturnType<typeof fixture>)=>{f.approvals[0]!.status='pending'}],
  ['held node',(f:ReturnType<typeof fixture>)=>{f.run.supervisor!.holds.work='hold'}],
  ['unfinished task',(f:ReturnType<typeof fixture>)=>{delete f.run.nodes.work!.finishedAt}],
  ['failed task',(f:ReturnType<typeof fixture>)=>{f.run.nodes.work!.failureReason='failed'}],
  ['missing frozen archive',(f:ReturnType<typeof fixture>)=>{delete f.run.nodes.merge!.delivery!.archive}],
  ['external review not approved',(f:ReturnType<typeof fixture>)=>{f.run.nodes.review!.externalReview!.verdict='changes_requested'}],
 ] as const)('rejects %s at the core replay boundary',(_label,mutate)=>{
  const f=fixture();mutate(f);expect(pausedFinalDeliveryReady(f.run,f.approvals)).toBe(false);expect(reduce(f.state,sign())).toBe(f.state);
 });
 it('does not allow PM signature, stale graph/version, or paused extend',()=>{
  const f=fixture();expect(reduce(f.state,sign('pm'))).toBe(f.state);expect(reduce(f.state,sign('user',5))).toBe(f.state);expect(reduce(f.state,sign('user',6,2))).toBe(f.state);
  const e=sign() as Extract<OrchestratorEvent,{type:'supervisor.command'}>;e.receipt.kind='extend';e.receipt.deliveryVersion=2;expect(reduce(f.state,e)).toBe(f.state);
 });
});
