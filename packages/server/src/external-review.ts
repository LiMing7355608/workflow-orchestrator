import { createHash } from 'node:crypto';
import { z } from 'zod';
import { nodePublishedInputs, nodeControlVersion, grantedModel, type RunFacts, type OrchestratorEvent } from '@orchestrator/core';
export const digest=(s:string)=>createHash('sha256').update(s,'utf8').digest('hex');
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const commit=z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
const textPart=z.object({text:z.string().min(12).max(65536),sha256:hash}).strict();
const decision=z.enum(['approved','changes_requested']);
export const hideCallsBody=z.object({callIds:z.array(z.string().uuid()).min(1).max(32), expectedModel:z.string().min(1).max(160)}).strict();
const bodySchema=z.object({format:z.literal('external-review-v1'),executor:z.string().min(6).max(100).regex(/^Dot[ ·:：/-]子代理[^<>\r\n]*$/),
 reviewedAt:z.string().datetime({offset:true}),runId:id,nodeId:id,reviewHead:commit,verifiedInputs:z.array(z.object({nodeId:id,commit}).strict()).min(1).max(100),
 decision,report:textPart, evidence:z.array(textPart.extend({name:id}).strict()).min(1).max(40),
 checks:z.array(z.object({index:z.number().int().nonnegative(),status:z.enum(['passed','failed','limited']),
 observation:z.string().trim().min(12).max(2400),evidence:z.array(id).min(1).max(15)}).strict()).min(1).max(100)
}).strict();
export const externalSubmit=z.object({expectedToken:hash,receipt:bodySchema}).strict();
export type ReviewReceipt=z.infer<typeof bodySchema>;
export const publicDigest=(receipt:ReviewReceipt)=>digest(JSON.stringify(receipt));
export function proofError(body:ReviewReceipt, criteria:number):string|undefined {
 if(Buffer.byteLength(JSON.stringify(body),'utf8')>384*1024) return '复验摘要过大';
 if(body.report.sha256!==digest(body.report.text)||body.evidence.some(e=>e.sha256!==digest(e.text))) return '报告或证据摘要不匹配';
 const evidence=new Set(body.evidence.map(e=>e.name));
 if(evidence.size!==body.evidence.length||body.checks.length!==criteria||body.checks.some((c,i)=>c.index!==i||c.evidence.some(e=>!evidence.has(e)))) return '证据引用或逐条验收覆盖不完整';
 if((body.decision==='approved')!==body.checks.every(c=>c.status==='passed')) return '裁决与逐条验收结果不一致；未验证或失败项不能批准';
}
export function replayExternal(e:Extract<OrchestratorEvent,{type:'review.external'}>) {
 const p=bodySchema.safeParse(e.body);
 if(!p.success || !e.summary || typeof e.failedAt!=='string' || !Number.isInteger(e.controlEpoch) || e.controlEpoch<0)return false;
 const b=p.data,s=e.summary;
 return !proofError(b,b.checks.length) && e.runId===b.runId && e.nodeId===b.nodeId && e.at===s.at &&
 b.executor===s.executor && b.decision===s.verdict && b.reviewHead===s.reviewHead && b.report.sha256===s.reportSha256 &&
 s.receiptId===publicDigest(b) && JSON.stringify(b.verifiedInputs)===JSON.stringify(e.verifiedInputs);
}
export class HandoffError extends Error { constructor(message:string,readonly status=409){super(message);} }
export function eligible(run:RunFacts,nodeId:string) {
 const n=Object.hasOwn(run.nodes,nodeId)?run.nodes[nodeId]:undefined;
 // Explicitly a last independent review before a real named human gate. This is not a general node-state setter.
 const repaired=!!(run.externalRework && run.externalRework.reviewId===nodeId && !n?.startedAt && run.externalRework.targets.every(t=>
   run.nodes[t.id]?.externalImplementation?.bundleId===run.externalRework!.bundleId&&!!run.nodes[t.id]?.publishedCommit&&!run.nodes[t.id]?.failureReason));
 if(!n || n.type!=='review' || (!repaired && (!n.failureReason || !n.finishedAt)) || n.controlHold || n.escalated || n.externalReview ||
    !run.frozenAt || !run.supervisor || run.supervisor.awaitingConfirmation || run.completedAt || run.pausedAt ||
    run.supervisor.holds[nodeId] || !n.acceptance?.length)throw new HandoffError('仅可接替空闲、未审批的失败终审节点');
 const children=Object.values(run.nodes).filter(x=>x.dependsOn.includes(nodeId));
 if(children.length!==1 || children[0]!.type!=='approval' || children[0]!.dependsOn.length!==1 || children[0]!.startedAt || children[0]!.controlHold ||
    run.supervisor.holds[children[0]!.id]) throw new HandoffError('找不到本轮唯一未启动的人工审批');
 const inputs=nodePublishedInputs(run,n);
 const others=Object.values(run.nodes).filter(x=>x.type==='implement');
 if(!inputs.length || others.length!==inputs.length || others.some(x=>!x.finishedAt || x.failureReason || !x.publishedCommit) ||
    new Set(inputs.map(i=>i.nodeId)).size!==inputs.length || inputs.some(i=>!commit.safeParse(i.commit).success))throw new HandoffError('已发布输入不齐全');
 return {n,gate:children[0]!.id,inputs};
}
export async function reviewPreview(run:RunFacts,nodeId:string,head:(r:RunFacts,id:string,inputs:{nodeId:string;commit:string}[])=>Promise<string>) {
 const {n,gate,inputs}=eligible(run,nodeId); const reviewHead=await head(run,nodeId,inputs);
 const binding={runId:run.id,nodeId,controlEpoch:n.controlEpoch??0,failedAt:n.finishedAt??run.externalRework!.at,graphVersion:nodeControlVersion(run),gate,reviewHead,verifiedInputs:inputs,criteria:n.acceptance!,assignedModel:grantedModel(run.modelGrants,n)?.model};
 return {...binding,token:digest(JSON.stringify(binding))};
}
export function proveSubmission(p:Awaited<ReturnType<typeof reviewPreview>>, token:string, receipt:ReviewReceipt, now=Date.now()) {
 if(token!==p.token||receipt.runId!==p.runId||receipt.nodeId!==p.nodeId||receipt.reviewHead!==p.reviewHead||
    JSON.stringify(receipt.verifiedInputs)!==JSON.stringify(p.verifiedInputs))throw new HandoffError('复验或发布版本已变化');
 const t=Date.parse(receipt.reviewedAt);
 if(t>now+300000||t<Date.parse(p.failedAt)-300000)throw new HandoffError('复验时间不属于当前失败轮次');
 const err=proofError(receipt,p.criteria.length); if(err)throw new HandoffError(err,422);
}
export function selectHiddenCalls(events:readonly OrchestratorEvent[],runId:string,model:string,ids:string[]) {
 const unique=new Set(ids), rows=new Map<string,Extract<OrchestratorEvent,{type:'agent.usage'}>['record']>();
 if(unique.size!==ids.length)throw new HandoffError('调用编号重复',422);
 for(const e of events)if(e.runId===runId&&e.type==='agent.usage'&&unique.has(e.record.id))rows.set(e.record.id,e.record);
 if(rows.size!==unique.size||[...rows.values()].some(r=>r.status!=='failed'||r.requestedModel!==model))throw new HandoffError('仅能收起本次运行中与指定模型匹配的失败调用',422);
 return ids;
}
