import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Send, UserRound } from 'lucide-react';
import { Button } from '../ui/Button';
import { MarkdownText } from '../ui/MarkdownDocument';
import { ClientSource, ModelDisplay, ModelMark } from '../agents/ModelIdentity';
import { effortText, reviewTime, type IterationReceipt, type IterationReviewView, type ReviewControlIntent } from '../../lib/iteration-review';
import { ReviewReceiptPanel,reviewHint } from './ReviewReceiptPanel';
import { ReviewControls } from './ReviewControls';
import './iteration-composer.css';

export function ReviewModelIdentity({agentId,model,label,effort,status,receipt}:{agentId:string;model:string;label:string;effort?:string;status?:ReactNode;receipt?:IterationReceipt}) {
  const [openFor,setOpenFor]=useState<string>(),panelId=useId();const open=!!receipt&&openFor===receipt.id;
  return <><div className="ip-model"><ModelMark raw={model} className="ip-model-mark"/><div>
    <strong><ModelDisplay raw={model}/></strong><span><ClientSource agentId={agentId} label={label}/> · 思考 {effortText(effort)}</span>
  </div>{status??(receipt&&<button type="button" className="ip-state ir-model-receipts" aria-label={open?'收起审查回执':'查看审查回执'} aria-expanded={open} aria-controls={open?panelId:undefined} onClick={()=>setOpenFor(open?undefined:receipt.id)}>回执<ChevronDown size={12} aria-hidden="true"/></button>)}</div>
  {open&&receipt&&<ReviewReceiptPanel id={panelId} receipt={receipt}/>}</>;
}

export interface IterationChatProps {
  receipt:IterationReceipt;working:boolean;locked:boolean;feedback:string;pending:boolean;error?:string;
  onEdit:(s:string)=>void;onSend:()=>void;
  controlLocked?:boolean;manualDraft?:string;
  onReviewView?:(view:IterationReviewView,intent?:ReviewControlIntent)=>void;onReviewRefresh?:()=>void;onReviewLocalChange?:()=>void;onInvalidatePlan?:()=>void;
}
export function IterationReviewChat({receipt,working,locked,feedback,pending,error,onEdit,onSend,controlLocked,manualDraft,onReviewView,onReviewRefresh,onReviewLocalChange,onInvalidatePlan}:IterationChatProps) {
  const plan=receipt.plan,dialogue=receipt.dialogue;
  const actualCall=receipt.status==='running'||dialogue?.status==='running'||!!receipt.activeRequestId;
  const waitingOnly=!actualCall&&!!receipt.feedbackQueue?.some(q=>q.status==='queued');
  const modelState=actualCall?(receipt.stopRequestedAt?'终止中':'审查中'):waitingOnly?(receipt.queuePaused?'后续已暂停':'后续待处理'):receipt.status==='failed'?'失败':receipt.status==='interrupted'?'已中断':receipt.status==='cancelled'?'已终止':dialogue?.status==='failed'?'修订失败':dialogue?.status==='interrupted'?'修订中断':'已完成';
  const [openFor,setOpenFor]=useState<string>(),receiptPanelId=useId(),opened=openFor===receipt.id;
  const hint=reviewHint(receipt,actualCall);
  const activeNote=actualCall?receipt.monitor?.find(x=>x.requestId===(receipt.activeRequestId??receipt.id))?.events.find(e=>e.kind==='public_note'):undefined;
  const chat=useRef<HTMLDivElement>(null),nearEnd=useRef(true);
  const feedbackId=useId();
  const last=dialogue?.turns?.at(-1)?.id;
  useEffect(()=>{if(chat.current&&nearEnd.current)chat.current.scrollTop=chat.current.scrollHeight;},[last,working,activeNote?.note]);
  const lastUser=[...(dialogue?.turns||[])].reverse().find(t=>t.role==='user');
  const limit=(dialogue?.requests?.length||0)>=8;
  const canSend=!!plan&&!!dialogue&&!working&&!locked&&(pending||(!limit&&!!feedback.trim()&&feedback.trim().length<=2000));
  const directEditor=<div className="ip-feedback">
        <label htmlFor={feedbackId}>审查要求 <small>{dialogue?.requests?.length||0}/8 次修订</small></label>
        <textarea id={feedbackId} rows={2} placeholder="输入反馈…" value={feedback} maxLength={2000}
          disabled={locked||working||pending||limit||!plan||!dialogue} onChange={e=>onEdit(e.target.value)}/>
        {limit&&<p className="ip-empty">已达修订上限。</p>}
        <div>{manualDraft?.trim()&&!feedback.trim()&&!locked&&!working&&<Button type="button" variant="ghost" size="sm" onClick={()=>onEdit(manualDraft.slice(0,2000))}>沿用此前需求草稿</Button>}
        <details className="ip-session"><summary title="应用会话与模型上下文">会话</summary><p>同一逻辑会话持续审查，不保证复用原生 CLI 窗口。{dialogue?.sessionId&&<code title={dialogue.sessionId}>{dialogue.sessionId.slice(0,12)}</code>}</p></details>
        <Button type="button" size="sm" data-send-feedback disabled={!canSend} onClick={onSend}><Send size={14}/>{pending?'核对原反馈':'发送反馈'}</Button></div>
      </div>;
  return <section className="ip-chat" aria-label="审查会话">
      <ReviewModelIdentity agentId={receipt.reviewer.agentId} model={receipt.reviewer.model} label={receipt.reviewer.label} effort={receipt.reviewer.reasoningEffort}
        status={<button type="button" data-model-review-state className={'ip-state ir-model-receipts'+(actualCall?' ip-active':'')} aria-label={opened?'收起审查回执':'查看审查回执'} aria-expanded={opened} aria-controls={opened?receiptPanelId:undefined} title={opened?'收起调用回执':'查看调用回执'} onClick={()=>setOpenFor(opened?undefined:receipt.id)}>
          {actualCall&&<i aria-hidden="true"/>}<span role="status" data-review-state-label>{modelState}</span>
          {hint&&<span className="ir-monitor-hint" title={hint}>{hint}</span>}<ChevronDown size={12} aria-hidden="true"/></button>}/>
      {opened&&<ReviewReceiptPanel receipt={receipt} id={receiptPanelId}/>} 
      <div className="ip-chat-log" role="log" aria-label="审查公开对话" aria-live="polite" ref={chat} onScroll={e=>{
        const t=e.currentTarget;nearEnd.current=t.scrollHeight-t.clientHeight-t.scrollTop<36;
      }}>
        {dialogue?.turns?.length?dialogue.turns.map(turn=><div className={'ip-turn ip-'+turn.role} key={turn.id} data-review-turn={turn.role}>
          {turn.role==='assistant'?<ModelMark raw={receipt.reviewer.model} className="ip-avatar"/>:<span className="ip-user-avatar"><UserRound size={14}/></span>}
          <div className="ip-turn-main"><span className="ip-turn-meta">{turn.role==='assistant'?'审查 Agent':'你'} <time>{reviewTime(turn.at)}</time></span>
            <div className="ip-bubble"><MarkdownText text={turn.text}/></div></div>
        </div>):working?null:<p className="ip-empty">暂无对话</p>}
        {activeNote?.note&&<div className="ip-turn ip-assistant" data-review-live-note><ModelMark raw={receipt.reviewer.model} className="ip-avatar"/><div className="ip-turn-main"><span className="ip-turn-meta">审查 Agent · 公开片段</span><div className="ip-bubble">{activeNote.note}</div></div></div>}
      </div>
      {dialogue?.error&&<p role="alert" className="ir-warn">{dialogue.error} 本次反馈未纳入。{lastUser&&!working&&!pending&&!locked&&<button type="button" onClick={()=>onEdit(lastUser.text)}>重填上次反馈</button>}</p>}
      {error&&<p role="alert" className="ir-warn">{error}</p>}
      {receipt.focus&&<details className="ir-focus-receipt"><summary><b>审查重点</b><span>{receipt.focus}</span></summary><p>{receipt.focus}</p></details>}
      {onReviewView&&onReviewRefresh&&onReviewLocalChange&&onInvalidatePlan?<ReviewControls receipt={receipt} locked={!!controlLocked}
        feedback={feedback} onEdit={onEdit} manualDraft={manualDraft} onView={onReviewView} onRefresh={onReviewRefresh}
        onLocalChange={onReviewLocalChange} onInvalidatePlan={onInvalidatePlan}>{directEditor}</ReviewControls>:directEditor}
    </section>;
}
