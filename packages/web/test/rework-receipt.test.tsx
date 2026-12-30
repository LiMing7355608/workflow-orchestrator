import {describe,it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {ReviewReworkReceipt} from '../src/components/run/ReviewReworkReceipt';
import type {WorkflowRunDetail,ReviewReceiptInfo} from '../src/types/workflow';
import {inboxEntries} from '../src/components/home/WorkbenchInbox';
const receipt:ReviewReceiptInfo={at:'2026-12-30T12:06:08Z',approvalId:'ap1',callId:'id',bound:true,agentId:'opencode',requestedModel:'minimax-m3.1-flash',issues:[{nodeId:'ui',confirmedTarget:true,reason:'默认筛选 422',files:['ui.js'],requiredChanges:['正确设置空值']},{nodeId:'unknown',confirmedTarget:false,reason:'需核对',files:[],requiredChanges:[]}],scopeNotes:[{nodeId:'ui',graphVersion:2,at:'now'}],appliedTargets:[]};
const run={id:'r',title:'App',status:'waiting_for_boss',updatedAt:'now',nodes:[{id:'gate',type:'review',agent:'OpenCode',title:'独立复核',status:'waiting_approval'},{id:'ui',type:'implement',title:'驾驶舱',status:'completed'}],pendingApprovals:[{id:'ap1',nodeId:'gate',reworkOnly:true,requestedAt:'a'}],reviewReceipts:{gate:receipt}} as unknown as WorkflowRunDetail;
const view=(r?:ReviewReceiptInfo)=>renderToStaticMarkup(<ReviewReworkReceipt run={run} nodeId="gate" receipt={r} onNode={()=>{}}/>);
describe('返工回执用户界面',()=>{
 it('shows targets, recommendations, files, unknown ownership, amended scope and an opt-in public original without acting',()=>{
  const html=view(receipt);for(const t of ['返工回执','驾驶舱','默认筛选 422','正确设置空值','ui.js','目标节点待编排器确定','图 v2','仅要求 Edge','查看本次公开原文','尚无已核实的决定','调用配置'])expect(html).toContain(t);
  expect(html).not.toContain('交付成功');expect(html).not.toContain('已安排返工');
 });
 it('never guesses missing receipts or makes a recommendation look like an actual reset',()=>{
  expect(view()).toContain('未取得这次审查的具体整改项');expect(view()).not.toContain('查看本次公开原文');
  const html=view({...receipt,pm:{phase:'decided',action:'rework',requestId:'x',agentId:'pm',model:'test',reason:'先修筛选',targets:['ui'],items:[]}});
  expect(html).toContain('先修筛选');expect(html).not.toContain('实际安排：');
 });
 it('inbox routes to this exact review rather than showing a false approve prompt or all verified inputs',()=>{
   const e=inboxEntries([run],{r:run},[])[0]!;expect(e.href).toContain('node=gate');expect(e.evidence).toContain('1 个建议节点');expect(e.evidence).not.toContain('批准或退回');
 });
});