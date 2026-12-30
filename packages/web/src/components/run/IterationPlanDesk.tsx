import { useEffect, useId, useRef, useState } from 'react';
import { BookOpen, Check, ChevronRight, FileText, ListTree } from 'lucide-react';
import { MarkdownText } from '../ui/MarkdownDocument';
import { reviewTime, unappliedQueueRequirements, type IterationReceipt, type PlanPick } from '../../lib/iteration-review';

import { IterationReviewChat, type IterationChatProps } from './IterationReviewChat';
export { ReviewModelIdentity } from './IterationReviewChat';

export function IterationPlanDesk({receipt,generation,accepted,working,locked,feedback,pending,error,onEdit,onSend,children,...controls}:{
  receipt:IterationReceipt; generation:number; accepted?:PlanPick; working:boolean; locked:boolean; feedback:string;pending:boolean;error?:string;
  onEdit:(s:string)=>void;onSend:()=>void;children?:React.ReactNode;
}&Pick<IterationChatProps,'controlLocked'|'manualDraft'|'onReviewView'|'onReviewRefresh'|'onReviewLocalChange'|'onInvalidatePlan'>) {
  const plan=receipt.plan;
  const unapplied=unappliedQueueRequirements(receipt).length;
  const waitingOnly=working&&receipt.status!=='running'&&receipt.dialogue?.status!=='running'&&!receipt.activeRequestId&&!!receipt.feedbackQueue?.some(q=>q.status==='queued');
  const [contents,setContents]=useState(true),[full,setFull]=useState(false);
  const documentBody=useRef<HTMLDivElement>(null);
  const documentId=useId();
  const adopted=!!plan&&accepted?.reviewId===receipt.id&&accepted.planRevision===plan.revision&&accepted.planSha256===plan.sha256&&!working;
  const oldAdoption=accepted?.reviewId===receipt.id&&!adopted;
  useEffect(()=>{if(documentBody.current)documentBody.current.scrollTop=0;},[receipt.id,plan?.revision]);
  return <div className="ip-desk" data-review-workspace data-review-initial={!plan||undefined}>
    <IterationReviewChat key={receipt.id} receipt={receipt} working={working} locked={locked} feedback={feedback} pending={pending} error={error} onEdit={onEdit} onSend={onSend} {...controls}/>
    <section className="ip-document" aria-label={'第 ' + generation + ' 版项目方案'}>
      <header className="ip-pane-head"><BookOpen size={16}/><strong>迭代方案 · V{generation}</strong>
        {plan&&<span className="ip-revision" title={plan.sha256}>修订 {plan.revision}</span>}</header>
      {!plan?<p className="ip-empty">{working?'生成中的方案将在返回后显示。':'未获得可读取的完整方案。'}</p>:<>
        <div className="ip-document-intro">
          <span className="ip-doc-mark"><FileText size={19}/></span><div><h3>{plan.title}</h3><p>{plan.summary}</p>
          <span className="ip-doc-meta">{reviewTime(plan.updatedAt)} · {plan.sha256.slice(0,8)}{receipt.mode==='mock'?' · 模拟':plan.artifactReady===true?' · 已落盘':''}</span></div>
        </div>
        {plan.source&&<details className="ip-source"><summary>方案依据</summary><p>{plan.source.title||plan.source.reference||'已签收上一版规划资料'}{plan.source.sha256&&' · '+plan.source.sha256.slice(0,8)}{plan.source.verified&&' · 已核对'}</p>{plan.artifactPath&&<p>{plan.artifactPath}</p>}</details>}
        <div className="ip-document-tools"><button type="button" aria-pressed={contents} onClick={()=>setContents(v=>!v)}><ListTree size={14}/>目录</button>
          <button type="button" aria-expanded={full} aria-controls={documentId} onClick={()=>setFull(v=>!v)}>{full?'紧凑阅读':'展开阅读'}<ChevronRight size={13}/></button></div>
        {contents&&<nav className="ip-doc-toc" aria-label="方案目录">{plan.sections.map((s,i)=><button type="button" key={s.id} onClick={()=>{const body=documentBody.current,node=body?.querySelectorAll('[data-plan-section]')[i];if(body&&node)body.scrollTop+=(node.getBoundingClientRect().top-body.getBoundingClientRect().top);}}><b>{String(i+1).padStart(2,'0')}</b>{s.title}</button>)}</nav>}
        <div id={documentId} ref={documentBody} className={'ip-doc-scroll'+(full?' ip-doc-full':'')} tabIndex={0} aria-label="完整优化方案正文">
          {plan.sections.map((s,i)=><article className="ip-doc-section" key={s.id} data-plan-section={s.id}><h4><b>{String(i+1).padStart(2,'0')}</b>{s.title}</h4><MarkdownText text={s.body}/></article>)}
        </div>
        {children&&<details className="ip-advice"><summary>独立优化建议与验收</summary>{children}</details>}
        {unapplied>0&&!working&&<p role="status" className="ir-queue-unapplied">{unapplied} 条要求未纳入，可重试或采纳现版。</p>}
        <div className="ip-adopt"><span role="status">{working?'暂不可采纳':adopted?<><Check size={13}/> 已采纳修订 {plan.revision}</>:plan.artifactReady===false?'尚未核验落盘':oldAdoption?'新版待采纳':'待采纳'}</span>
          {plan.artifactReady===true&&<span>{receipt.mode==='mock'?'模拟落盘':'已落盘'}</span>}</div>
      </>}
    </section>
  </div>;
}
