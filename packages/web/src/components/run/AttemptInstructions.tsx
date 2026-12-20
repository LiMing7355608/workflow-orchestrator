import { useEffect, useRef, useState } from 'react';
import type { WorkflowNode, WorkflowRunDetail } from '../../types/workflow';
import { humanError, instructionLabel, intentKey, readInstructions, sendInstruction, type InstructionReceipt } from '../../lib/run-supervisor';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import { Button } from '../ui/Button';

export function AttemptInstructions({run,node,onDiscuss}:{
  run:WorkflowRunDetail;node:WorkflowNode;onDiscuss?:(id:string)=>void;
}) {
  const state=useLiveSnapshot(()=>readInstructions(run.id,node.id));
  const [draft,setDraft]=useState(''),[bound,setBound]=useState<string|null>(null);
  const [posted,setPosted]=useState<InstructionReceipt|null>(null),[failure,setFailure]=useState('');
  const [sending,setSending]=useState(false),lock=useRef(false);
  const intent=useRef<ReturnType<typeof intentKey>|null>(null);
  // Poll only while this attempt is on screen. A restarted server cannot reconstruct an in-process handle.
  useEffect(()=>{void state.refresh();if(node.status!=='running')return;const t=window.setInterval(state.refresh,5000);return()=>clearInterval(t);},[node.status,node.startedAt,state.refresh]);
  const cap=state.data, active=cap?.active;
  const supported=cap?.capability==='negotiated';
  const stale=Boolean(bound && bound!==active?.attemptId);
  const blocked=!run.supervisorEnabled||Boolean(run.recoveryIssue)||run.status==='paused'||node.status!=='running';
  const receipts=cap?.receipts??[];
  const shown=(posted&&!receipts.some(r=>r.attemptId===posted.attemptId&&r.requestId===posted.requestId)?[posted,...receipts]:[...receipts])
    .sort((a,b)=>b.at.localeCompare(a.at));
  async function submit() {
    if(!active?.ready || !supported || blocked || stale || lock.current || !draft.trim() || bound!==active.attemptId)return;
    lock.current=true;setSending(true);setFailure('');
    const text=draft.trim();
    try{
      intent.current=intentKey(intent.current,[run.id,node.id,bound,text]);
      const response=await sendInstruction(run.id,node.id,active.attemptId,intent.current.id,text);
      if(response.attemptId!==bound || response.requestId!==intent.current.id || !Object.hasOwn(instructionLabel,response.status)) {
        throw new Error('未获得匹配本次尝试的回执，不会当作已送达。');
      }
      setPosted(response);if(response.status==='acknowledged'){setDraft('');setBound(null);intent.current=null;}
    }catch(ex){setFailure(humanError(ex));}
    finally{lock.current=false;setSending(false);void state.refresh();}
  }
  return <section className="space-y-2 rounded-lg border border-line bg-surface p-3 text-xs" aria-label="在途补充指令">
    <h3 className="font-semibold">在途补充指令</h3>
    <p className="text-muted" role="status">{!cap?(state.loading?'正在读取接入能力…':'接入能力暂不可核实。'):
      !supported?'这个接入不支持向正在执行的尝试追加指令。':
      !active?'支持协商在途指令；当前没有可接收的尝试。':
      !active.ready?'执行端尚未建立可确认的接收通道。':'可向当前执行尝试发送补充要求，只有执行端确认后才标为收到。'}</p>
    {!cap&&!state.loading&&<Button size="sm" variant="link" onClick={state.reload}>重新读取能力</Button>}
    {supported && active && <form onSubmit={e=>{e.preventDefault();void submit();}} className="space-y-2">
      <label className="block">给当前尝试的补充要求<textarea rows={2} maxLength={4000} value={draft} disabled={blocked||sending||!active.ready} onChange={e=>{
        setDraft(e.target.value);if(!draft||!e.target.value)setBound(e.target.value?active.attemptId:null);
      }} className="mt-1 block w-full rounded-lg border border-line bg-surface p-2" /></label>
      {stale&&<div role="alert" className="text-warning">之前的执行尝试已变化。不会把草稿转发给新的尝试。
        <Button size="sm" variant="link" onClick={()=>{setBound(active.attemptId);intent.current=null;}}>改为发送给当前尝试</Button></div>}
      <Button type="submit" size="sm" disabled={blocked||sending||!active.ready||!draft.trim()||stale}>{sending?'正在请求回执…':'发送补充要求'}</Button>
    </form>}
    {failure&&<p role="alert" className="text-danger">{failure}</p>}
    {!!shown.length&&<ul aria-label="在途指令回执" className="space-y-1">{shown.slice(0,5).map(r=><li key={r.attemptId+':'+r.requestId}>
      {instructionLabel[r.status]} · {r.actor==='supervisor'?'PM · ':r.actor==='user'?'用户 · ':''}{r.attemptId===active?.attemptId?'当前尝试':'历史尝试'} · {new Date(r.at).toLocaleTimeString()}</li>)}</ul>}
    {(!supported||shown.some(r=>r.status!=='acknowledged'))&&<p className="text-muted">
      可以等待本次结束后再追加任务，或在节点操作中自行停止、核对产物后重派；这里不会自动中断或重发。
      {onDiscuss&&<Button variant="link" size="sm" onClick={()=>onDiscuss(node.id)}>与 PM 讨论后续安排</Button>}
    </p>}
  </section>;
}
