import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Info, Pause, Play, RotateCcw, Send, Square, Trash2, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { HttpOperationError } from '../../lib/api';
import { activeReviewCall, hasPendingReviewWork, readReviewOperation, reviewControlAcknowledged,
  reviewTime, sameBase, sendReviewControl, storeReviewOperation, visibleReceipts,
  type IterationReceipt, type IterationReviewView, type ReviewControlIntent, type ReviewQueueItem } from '../../lib/iteration-review';

const statusLabel:Record<ReviewQueueItem['status'],string>={queued:'已排队',running:'处理中',completed:'已纳入',failed:'未纳入 · 失败',interrupted:'未纳入 · 中断',cancelled:'已撤销'};
const actionLabel:Record<ReviewControlIntent['kind'],string>={queue:'加入审查队列',retry:'重试原要求',cancel:'撤销未发要求',pause:'暂停后续处理',resume:'恢复后续处理',stop:'终止本次调用',restart:'重新开始原审查',remove:'移除该记录'};

export interface ReviewControlProps {
  receipt:IterationReceipt;locked:boolean;feedback:string;onEdit:(text:string)=>void;
  onView:(view:IterationReviewView,intent?:ReviewControlIntent)=>void;onRefresh:()=>void;onLocalChange:()=>void;
  onInvalidatePlan:()=>void;manualDraft?:string;children?:ReactNode;
}
export function ReviewControls({receipt,locked,feedback,onEdit,onView,onRefresh,onLocalChange,onInvalidatePlan,manualDraft,children}:ReviewControlProps) {
  const [local,setLocal]=useState(()=>readReviewOperation(receipt)),[busy,setBusy]=useState(false),[err,setErr]=useState('');
  const [confirm,setConfirm]=useState<ReviewControlIntent>();
  const [history,setHistory]=useState(false);
  const mounted=useRef(true),flight=useRef(false),fieldId=useId();
  const rows=receipt.feedbackQueue||[];
  const active=hasPendingReviewWork(receipt),call=activeReviewCall(receipt),unfinished=rows.some(q=>q.status==='queued'||q.status==='running');
  const pending=local.pending;
  const noPlanTerminal=!receipt.plan&&['failed','interrupted','cancelled'].includes(receipt.status)&&!call&&!unfinished;
  const canRestart=!receipt.plan&&['failed','interrupted','cancelled'].includes(receipt.status)&&!call;
  const queueAllowed=(receipt.status==='running'||receipt.status==='completed')&&(!receipt.stopRequestedAt||!call);
  const queueMode=queueAllowed&&(active||!!receipt.queuePaused||pending?.kind==='queue'||pending?.kind==='retry');
  const blocked=locked||busy||!!pending;
  const currentRows=rows.filter(q=>q.status==='queued'||q.status==='running'||q.status==='failed'||q.status==='interrupted');
  const historyRows=rows.filter(q=>!currentRows.includes(q));
  const queueLimit=rows.filter(q=>q.status!=='cancelled').length>=8;
  function save(next=readReviewOperation(receipt)){
    if(!storeReviewOperation(receipt,next))return false;
    setLocal(next);onLocalChange();return true;
  }
  function clear(intent:ReviewControlIntent){
    if(intent.kind==='queue'&&intent.message===feedback.trim())onEdit('');
    save({text:'',pending:undefined});
  }
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    if(pending&&reviewControlAcknowledged(receipt,pending)){clear(pending);setErr('');}
  },[receipt,pending?.kind,pending?.requestId]);
  useEffect(()=>{
    const sync=()=>{if(mounted.current){setLocal(readReviewOperation(receipt));onLocalChange();}};
    window.addEventListener('storage',sync);return()=>window.removeEventListener('storage',sync);
  },[receipt.id]);
  async function execute(intent:ReviewControlIntent){
    if(locked||flight.current)return;
    const latest=readReviewOperation(receipt);
    // A lost acknowledgement always reuses the persisted exact request. Never
    // replace a stop/queue/restart command with another model action.
    if(latest.pending&&JSON.stringify(latest.pending)!==JSON.stringify(intent))return;
    flight.current=true;setBusy(true);setErr('');setConfirm(undefined);
    try{
      if(!save({text:feedback,pending:intent}))throw Error('无法保存请求编号；本次未发送。');
      if(intent.kind==='queue'||intent.kind==='retry'||intent.kind==='restart')onInvalidatePlan();
      const next=await sendReviewControl(receipt,intent);
      if(!mounted.current)return;
      const updated=visibleReceipts(next,receipt.baseline.runId,receipt.baseline.commit,receipt.baseline.deliveryRevision).find(r=>r.id===receipt.id);
      if(!sameBase(next.baseline,receipt.baseline.runId,receipt.baseline.commit,receipt.baseline.deliveryRevision)||!reviewControlAcknowledged(updated,intent)){
        onView(next);throw Error('未确认本次操作结果。请核对原请求，不会自动重复执行。');
      }
      clear(intent);onView(next,intent);
    }catch(e){
      if(!mounted.current)return;
      // These responses definitively reject this request before model use; for
      // transport loss/5xx retain the same intent for explicit reconciliation.
      if(e instanceof HttpOperationError&&[400,403,404,409].includes(e.status))save({text:feedback,pending:undefined});
      setErr(e instanceof Error?e.message:'未收到明确回执；请核对原请求。');
    }finally{flight.current=false;if(mounted.current){setBusy(false);onRefresh();}}
  }
  function queue(){
    if(!queueMode||blocked||queueLimit||!feedback.trim()||feedback.trim().length>2000)return;
    void execute({kind:'queue',requestId:crypto.randomUUID(),message:feedback.trim()});
  }
  function retry(row:ReviewQueueItem){
    if(blocked||!receipt.plan||!['failed','interrupted'].includes(row.status))return;
    void execute({kind:'retry',requestId:crypto.randomUUID(),failedRequestId:row.requestId});
  }
  const line=(item:ReviewQueueItem)=><div className="ir-queue-row" data-queue-state={item.status} key={item.requestId}>
    <div><span className="ir-queue-badge" data-state={item.status}>{statusLabel[item.status]}{item.planRevision?' · 修订 '+item.planRevision:''}</span><p>{item.message}</p>{item.error&&<small>{item.error}</small>}</div>
    {item.status==='queued'&&<Button type="button" variant="ghost" size="sm" data-cancel-queued={item.requestId} disabled={blocked} onClick={()=>void execute({kind:'cancel',requestId:item.requestId})}>撤销未发</Button>}
    {['failed','interrupted'].includes(item.status)&&receipt.plan&&<Button type="button" variant="ghost" size="sm" data-retry-queued={item.requestId} disabled={blocked} onClick={()=>retry(item)}><RotateCcw size={13}/>重试</Button>}
  </div>;
  return <div className="ir-review-controls" data-review-controls>
    {(call||unfinished||receipt.queuePaused||canRestart||noPlanTerminal)&&<div className="ir-controls-bar">
      {(call||receipt.plan&&(unfinished||receipt.queuePaused))&&<Button type="button" size="sm" variant="secondary" data-pause-review title="暂停仅阻止后续队列；当前调用可能继续" disabled={blocked} onClick={()=>void execute({kind:receipt.queuePaused?'resume':'pause'})}>
        {receipt.queuePaused?<Play size={13}/>:<Pause size={13}/>} {receipt.queuePaused?'恢复后续':'暂停后续'}</Button>}
      {call&&<Button type="button" size="sm" variant="secondary" data-stop-review title="终止当前实际调用，保留已经落盘的计划" disabled={blocked||!!receipt.stopRequestedAt}
        onClick={()=>setConfirm({kind:'stop',expectedActiveRequestId:call})}><Square size={13}/>{receipt.stopRequestedAt?'正在终止…':'终止当前'}</Button>}
      {canRestart&&<Button size="sm" type="button" variant="secondary" data-restart-review disabled={blocked} onClick={()=>setConfirm({kind:'restart',requestId:crypto.randomUUID()})}><RotateCcw size={13}/>{receipt.incomplete?'继续补全':'重试本次审查'}</Button>}
      {noPlanTerminal&&<Button type="button" size="sm" variant="ghost" data-remove-review disabled={blocked} onClick={()=>setConfirm({kind:'remove'})}><Trash2 size={13}/>移除记录</Button>}
      {call&&receipt.queuePaused&&<span title="当前调用可能仍在继续。">后续已暂停</span>}
    </div>}
    {confirm&&<div className="ir-control-confirm" role="group" aria-label="确认审查操作">
      <p>{confirm.kind==='stop'?'仅终止当前调用，保留已落盘计划和队列；不影响其他 Agent。':confirm.kind==='restart'?(receipt.incomplete?'用原审查模型继续补全已保留的章节，可能消耗额度。':'以相同审查模型、档位与重点重新开始，可能消耗额度。'):'从审查列表移除这次未完成记录，保留实际审计和原生 CLI 历史。'}<small>{receipt.reviewer.model} · {reviewTime(receipt.createdAt)}</small></p>
      <Button type="button" size="sm" variant="ghost" onClick={()=>setConfirm(undefined)}><X size={12}/>取消</Button>
      <Button type="button" size="sm" data-confirm-review-control={confirm.kind} onClick={()=>void execute(confirm)}>确认</Button>
    </div>}
    {!!currentRows.length&&<div className="ir-queue-current" aria-label="审查追加要求">{currentRows.map(line)}</div>}
    {!!historyRows.length&&<details className="ir-queue-history" open={history} onToggle={e=>setHistory(e.currentTarget.open)}><summary>历史要求 · {historyRows.length} 条</summary>{historyRows.map(line)}</details>}
    {pending&&<div role="status" className="ir-control-confirm"><p>待核对：{actionLabel[pending.kind]}。沿用原请求，不自动重发。</p>
      <Button type="button" size="sm" variant="ghost" onClick={onRefresh}>刷新回执</Button>
      <Button type="button" size="sm" variant="secondary" data-recheck-review-control disabled={busy||locked} onClick={()=>void execute(pending)}>核对原请求</Button></div>}
    {err&&<p role="alert" className="ir-warn">{err}</p>}
    {queueMode?<div className="ip-feedback ir-queue-editor">
      <label htmlFor={fieldId}>追加审查要求 <small>{feedback.length}/2000</small></label>
      <textarea id={fieldId} data-review-queue-input rows={2} maxLength={2000} placeholder="输入反馈…" value={feedback} disabled={blocked||queueLimit} onChange={e=>onEdit(e.target.value)}/>
      {queueLimit&&<p className="ir-feedback">已达反馈上限。</p>}
      
      <div><span className="ir-queue-note" title="当前调用返回后，按同一逻辑审查会话和模型依次处理；可能消耗额度。"><Info size={13}/>按序处理</span>{manualDraft?.trim()&&<Button type="button" size="sm" variant="ghost" disabled={blocked||!!feedback.trim()} onClick={()=>onEdit(manualDraft.slice(0,2000))}>沿用此前需求草稿</Button>}
      <Button type="button" size="sm" data-send-review-queue disabled={blocked||queueLimit||!feedback.trim()} onClick={queue}><Send size={14}/>加入队列</Button></div>
    </div>:children}
  </div>;
}
