import {describe,it,expect} from 'vitest';
import type {ApprovalRecord,OrchestratorEvent,RunFacts} from '@orchestrator/core';
import {publicReviewReceipts} from '../src/rework-receipt.js';
const id='run',nodeId='gate',at='2026-12-30T12:06:08.572Z',call='call-1';
const issue={nodeId:'ui',reason:'默认筛选返回 422，状态却为成功',files:['ui/app.js'],requiredChanges:['保留空选项值','失败时显示请求号']};
const approval={id:'ap-1',nodeId,runId:id,reworkOnly:true,status:'pending',requestedAt:at,verifiedInputs:[{nodeId:'ui',commit:'abcd'}]} as ApprovalRecord;
const run={id,nodes:{gate:{id:nodeId,type:'review',agentId:'oc',dependsOn:['ui']},ui:{id:'ui',type:'implement',dependsOn:[],acceptance:['用 Edge，保存截图。']}},supervisor:{receipts:[]}} as unknown as RunFacts;
function ev(type:string,extra:object={}):OrchestratorEvent{return {type,runId:id,nodeId,at,...extra} as OrchestratorEvent;}
const usage=ev('agent.usage',{record:{id:call,nodeId,agentId:'oc',requestedModel:'model-1',outputBinding:'admission-v1',status:'completed'}});
const out=(chunk:string,kind='text',callId=call,agentId='oc')=>ev('agent.output',{chunk,kind,callId,agentId});
const v=ev('review.verdict',{callId:call,verdict:'changes_requested'}),a=ev('review.escalated',{record:approval});
const trailer='ISSUES: '+JSON.stringify({issues:[issue]})+'\n\nVERDICT: CHANGES_REQUESTED';
const stream=[ev('node.started'),usage,out('PRIVATE_SENTINEL','thinking'),out('tool payload','tool'),out('narrative\n\n'+trailer.slice(0,20)),out(trailer.slice(20)),v,a];
describe('public approval and rework receipts',()=>{
 it('binds the split public final to exactly the rework request, not its input list, private/tool streams or a parallel speaker',()=>{
  const r=publicReviewReceipts(run,[...stream.slice(0,-2),out('other\n'+trailer,'result','OTHER'),out('forged\n'+trailer,'text',call,'other-agent'),v,a],[approval]).gate!;
  expect(r.approvalId).toBe('ap-1');expect(r.bound).toBe(true);expect(r.issues).toEqual([{...issue,confirmedTarget:true}]);expect(JSON.stringify(r)).not.toMatch(/PRIVATE_SENTINEL|tool payload|forged/);
  expect(r.requestedModel).toBe('model-1');expect(r.reportedModel).toBeUndefined();
 });
 it('cannot substitute the previous attempt, future/sibling call, parallel run or unbound evidence',()=>{
  expect(publicReviewReceipts(run,stream,[{...approval,id:'future'}]).gate).toBeUndefined();
  expect(publicReviewReceipts(run,[...stream.slice(0,-2),ev('node.reset'),v,a],[approval]).gate?.issues).toEqual([]);
  expect(publicReviewReceipts(run,stream.filter(e=>e.type!=='agent.usage'),[approval]).gate?.issues).toEqual([]);
  expect(publicReviewReceipts(run,[ev('agent.usage',{record:{id:call,nodeId:'elsewhere',agentId:'another',outputBinding:'admission-v1'}}),...stream],[approval]).gate?.issues).toEqual([]);
  expect(publicReviewReceipts(run,[...stream,ev('node.reset')],[]).gate?.historical).toBe(true);
  expect(publicReviewReceipts(run,[...stream,ev('review.verdict',{callId:'new',verdict:'approved'})],[]).gate).toBeUndefined();
 });
 it('keeps historical owner text but does not mark unconfirmed/missing owners as real rework targets',()=>{
  const newIssue={...issue,nodeId:'unknown'};const verdict=ev('review.verdict',{verdict:'changes_requested',issues:[newIssue]});
  const r=publicReviewReceipts(run,[verdict,a],[approval]).gate!;
  expect(r.bound).toBeUndefined();expect(r.issues).toEqual([{...newIssue,confirmedTarget:false}]);
 });
 it('handles handoff without borrowing newer approvals and doesn’t present suggested owners as dispatched work',()=>{
  const handoff=ev('approval.decided',{decision:'handoff',approvalId:approval.id,nextRecord:{...approval,id:'ap-2'}});
  const r=publicReviewReceipts(run,[...stream,handoff],[{...approval,id:'ap-2'}]).gate!;
  expect(r.issues).toHaveLength(1);expect(r.appliedTargets).toEqual([]);
  const later=ev('review.verdict',{callId:call,verdict:'changes_requested',recoveredApprovalId:approval.id,minimalRework:{nodeIds:['ui']},at:'later',issues:[issue]});
  expect(publicReviewReceipts(run,[...stream,later],[approval]).gate?.approvalId).toBe('ap-1');
  expect(publicReviewReceipts({...run,reworkBoundaries:[{source:'review',id:call,at:'later',nodeIds:['ui','gate']}]},[...stream,later],[]).gate?.appliedTargets).toEqual(['ui']);
 });
 it('compares only an adopted, still-applicable browser scope of the named node, not proposals or unrelated contracts',()=>{
  const receipt={requestId:'scope',actor:'user',kind:'amend',graphVersion:2,nodeIds:['ui']};
  const scope=ev('supervisor.command',{receipt,browserScope:{nodeId:'ui',selected:'edge',unavailable:'chrome'}});
  const verdict=ev('review.verdict',{callId:call,verdict:'changes_requested',issues:[{...issue,requiredChanges:['Chrome screenshot']}]});
  const rows=[scope,usage,verdict,a];const applied={...run,supervisor:{...run.supervisor!,receipts:[receipt]}} as RunFacts;
  expect(publicReviewReceipts(run,rows,[approval]).gate?.scopeNotes).toEqual([]);
  expect(publicReviewReceipts(applied,rows,[approval]).gate?.scopeNotes[0]?.graphVersion).toBe(2);
 });
 it('distinguishes non-binding PM messages, incomplete records, unrelated calls and explicitly verified decisions from actual dispatch',()=>{
  const d={phase:'decided',requestId:'pm1',reviewCallId:call,reviewNodeId:nodeId,action:'rework',agentId:'codex',model:'m',pmCallId:'pmactual',reason:'修复默认筛选',targets:['ui'],items:[{index:0,disposition:'fix',basis:'真实错误'}]};
  const msg=(v:unknown)=>ev('orchestrator.message',{decisionReceipt:v});
  expect(publicReviewReceipts(run,[...stream,msg({...d,reviewCallId:'unrelated'})],[approval]).gate?.pm).toBeUndefined();
  expect(publicReviewReceipts(run,[...stream,msg({...d,pmCallId:undefined})],[approval]).gate?.pm).toBeUndefined();
  const r=publicReviewReceipts(run,[...stream,msg(d)],[approval]).gate!;
  expect(r.pm?.phase).toBe('decided');expect(r.pm?.items[0]?.basis).toBe('真实错误');expect(r.appliedTargets).toEqual([]);
 });
});