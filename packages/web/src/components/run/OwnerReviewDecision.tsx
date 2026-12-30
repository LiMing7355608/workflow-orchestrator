import {useState} from 'react';
import {ClipboardCheck} from 'lucide-react';
import type {OwnerReviewView,WorkflowRunDetail} from '../../types/workflow';
import {Button} from '../ui/Button';

export function OwnerReviewDecision({run,nodeId,view,onDone,onDefer}:{run:WorkflowRunDetail;nodeId:string;view:OwnerReviewView;onDone?:()=>void;onDefer:()=>void}){
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const base='/api/runs/'+encodeURIComponent(run.id)+'/nodes/'+encodeURIComponent(nodeId);
 const names=(ids:string[])=>ids.map(id=>run.nodes.find(n=>n.id===id)?.title??id).join('、');
 async function submit(kind:'waive'|'rerun'){
   if(busy||!(kind==='waive'?view.canWaive:view.canRerun))return;setBusy(true);setMessage('');
   try{
     const response=await fetch(base+'/review-choice',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
       kind,approvalId:view.approvalId,token:view.token,scope:kind==='waive'?'conditional-only':'formal-rerun'})});
     const result=await response.json();
     setMessage(response.ok?(kind==='waive'?'已拒绝重跑，条件验收交接单已生成。':'已按本次确认的范围安排重跑。'):(result.message??'未提交，请核对当前回执。'));
   }catch{setMessage('未确认提交结果，请刷新核对；不会自动再发。');}
   finally{setBusy(false);onDone?.();}
 }
 async function accept(){
   if(!view.trial||!view.decisionToken||busy)return;
   setBusy(true);setMessage('');
   try{const res=await fetch(base+'/approve-conditional',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      approvalId:view.approvalId,token:view.decisionToken,projection:view.trial.projection,scope:'merge-published-files-only'})});
     const body=await res.json();setMessage(res.ok?'有条件文件包已合并。':body.message??'未确认合并结果。');}
   catch{setMessage('未确认合并结果。请刷新核对。');}finally{setBusy(false);onDone?.();}
 }
 return <section aria-label="编排器询问是否重跑" data-owner-review-choice className="my-2 rounded-xl border border-line bg-surface px-4 py-3 text-xs">
   <div className="flex items-center gap-2 text-sm font-semibold"><ClipboardCheck className="size-4 text-accent" aria-hidden/>编排器 · 审查决策
     <span className="text-xs font-normal text-muted">{view.outcome==='waive'?'已转条件验收':'待你决定'}</span></div>
   <p className="mt-2 font-medium">{run.nodes.find(n=>n.id===nodeId)?.title??nodeId}</p><p className="mt-1 whitespace-pre-wrap">{view.reason}</p>
   <p className="mt-1 text-muted">原审查：{view.reviewer??'所选审查 Agent'} · {view.originalVerdict==='approved'?'审查通过':'要求修改'}{view.pm&&<>；研判：{view.pm}</>}</p>
   {view.quality&&<p className="mt-1">质量与风险：{view.quality}</p>}{view.cost&&<p>投入：{view.cost}</p>}
   {!!view.roots.length&&<p className="mt-1">重跑：{names(view.roots)}{view.revalidate.length>0&&<>；下游重新核验：{names(view.revalidate)}</>}</p>}
   {view.issues.length>0&&<details className="mt-2"><summary className="cursor-pointer">原审查意见 · {view.issues.length}</summary><ol className="ml-5 mt-1 list-decimal">
     {view.issues.map((item,i)=><li key={i}><strong>{names([item.nodeId])}</strong>：{item.reason}{item.basis&&<p className="text-muted">编排器：{item.basis}</p>}</li>)}</ol></details>}
   {view.outcome==='waive'?<p className="mt-2">保留原审查结论，正式版未签收。
     {view.trial?.stage==='merged'?<a className="ml-2 text-accent underline" href={base+'/conditional-archive'} download>下载有条件交付包（{view.trial.package?.fileCount} 个文件）</a>:
       view.trial?<><span className="block">下一节点：{names([view.trial.gateId])}。仅合并已落盘文件，不补跑和不签收正式版。</span>
       <Button variant="secondary" size="sm" disabled={busy} onClick={()=>void accept()}>{view.trial.stage==='accepted'?'继续条件合并':'确认条件验收，交由编排器合并'}</Button></>:
       <span className="block">暂不能核实完整的已发布文件或唯一后续审批链；可先下载交接单。</span>}<a className="ml-2 text-accent underline" href={base+'/conditional-review'} download>下载条件验收交接单</a></p>:
     <><p className="my-2 text-muted">{view.hardBlock??view.rerunBlock??'跳过仅转有条件验收，不会把原审查改为通过。'}</p>
     <p className="mb-2 font-medium">是否按建议重跑，还是保留当前版本？</p>
     <div className="flex flex-wrap items-center gap-2">
       <Button size="sm" disabled={busy||!view.canWaive} variant="secondary" onClick={()=>void submit('waive')}>同意跳过，不重跑</Button>
       <Button size="sm" disabled={busy||!view.canRerun} onClick={()=>void submit('rerun')}>{run.status==='paused'?'恢复并按建议重跑':'同意按建议重跑'}{view.roots.length?'（'+view.roots.length+'）':''}</Button>
       <Button size="sm" variant="link" disabled={busy} onClick={onDefer}>继续暂停</Button>
     </div></>}
   {message&&<p className="mt-2 text-muted" role="status">{message}</p>}
 </section>;
}
