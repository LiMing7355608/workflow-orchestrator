import { useEffect, useRef, useState } from 'react';
import { ArrowRight, RefreshCcw } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Workspace';
import { HttpOperationError } from '../../lib/api';
import { confirmReviewFeedback, hasPendingReviewWork, unappliedQueueRequirements, readReviewOperation, iterationTeam, readComposer, readIterationReview, readMeetingIterationPlans, reviewFeedbackText, sameBase,
  sendIterationFeedback, storeComposer, visibleReceipts, withReviewFeedbackText, type ComposerDraft,
  type IterationReceipt, type IterationReviewView, type MeetingPlanEdition, type ReviewFeedbackAttempt } from '../../lib/iteration-review';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import { IterationReviewChat } from '../run/IterationReviewChat';

const textError=(error:unknown)=>error instanceof Error?error.message:'暂时无法连接本机审查服务。';
export function ProjectPlanDialogue({meetingId,edition,staleEdition,onPlanUpdate,onDraftUpdate}:{
  meetingId:string;edition:MeetingPlanEdition;staleEdition:boolean;onPlanUpdate:()=>void;onDraftUpdate:()=>void;
}) {
  const {sourceRunId:id,baseline,reviewId}=edition,{commit,deliveryRevision:revision}=baseline;
  const navigate=useNavigate(),alive=useRef(true),inflight=useRef(false),syncKey=useRef('');
  const [,controlsChanged]=useState(0);
  const [draft,setDraft]=useState(()=>readComposer(id,commit,revision));
  const [sending,setSending]=useState(false),[configuring,setConfiguring]=useState(false),[error,setError]=useState('');
  const {data,loading,stale,reload,refresh}=useLiveSnapshot(()=>readIterationReview(id).catch(()=>null),{retainOnError:true});
  const receipts=visibleReceipts(data??undefined,id,commit,revision);
  const receipt=receipts.find(r=>r.id===reviewId&&r.baseline.generation===baseline.generation);
  const samePlan=!!receipt?.plan&&receipt.plan.revision===edition.plan.revision&&receipt.plan.sha256===edition.plan.sha256;
  const active=receipts.some(hasPendingReviewWork)||edition.dialogueStatus==='running'||!!edition.pendingQueueCount;
  const controlPending=receipts.some(r=>!!readReviewOperation(r).pending);
  const blocked=!!draft.creating||!!draft.pending||!!draft.feedbackPending&&draft.feedbackPending.reviewId!==reviewId;
  const pending=draft.feedbackPending?.reviewId===reviewId;
  const canUse=!!receipt?.plan&&receipt.status==='completed'&&receipt.dialogue?.sessionId===reviewId&&
    receipt.plan.artifactReady===true&&!stale&&!staleEdition&&sameBase(receipt.baseline,id,commit,revision);
  const locked=blocked||controlPending||!canUse||(!samePlan&&!pending);
  const exactSelected=draft.acceptedPlan?.reviewId===reviewId&&draft.acceptedPlan.planRevision===edition.plan.revision&&
    draft.acceptedPlan.planSha256===edition.plan.sha256;
  const unapplied=unappliedQueueRequirements(receipt).length;
  const imported=edition.adoptions?.find(a=>a.planRevision===edition.plan.revision&&a.planSha256===edition.plan.sha256);

  function save(next:ComposerDraft){
    if(!storeComposer(id,commit,revision,next))return false;
    setDraft(next);onDraftUpdate();return true;
  }
  function update(change:(previous:ComposerDraft)=>ComposerDraft) {
    return save(change(readComposer(id,commit,revision)));
  }
  function receive(updated:IterationReceipt|undefined) {
    if(!updated||!alive.current)return;
    const local=readComposer(id,commit,revision),next=confirmReviewFeedback(local,updated);
    if(next!==local){if(save(next))setError('');}
    else setDraft(local);
    const stamp=JSON.stringify([updated.id,updated.plan?.revision,updated.plan?.sha256,updated.dialogue?.status,updated.queuePaused,updated.feedbackQueue?.map(q=>[q.requestId,q.status])]);
    if(syncKey.current!==stamp){syncKey.current=stamp;onPlanUpdate();}
  }
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  useEffect(()=>{
    const changed=()=>{if(alive.current){setDraft(readComposer(id,commit,revision));onDraftUpdate();}};
    const storage=(event:StorageEvent)=>{if(event.storageArea===localStorage&&event.key==='orchestrator.iteration-composer.v1:'+JSON.stringify([id,commit,revision]))changed();};
    const focus=()=>{changed();void refresh();onPlanUpdate();};
    window.addEventListener('storage',storage);window.addEventListener('focus',focus);
    return()=>{window.removeEventListener('storage',storage);window.removeEventListener('focus',focus);};
  },[id,commit,revision,refresh]);
  useEffect(()=>{if(receipt&&!stale)receive(receipt);},[receipt,stale]);
  useEffect(()=>{
    if(!active&&!pending&&!controlPending)return;
    const timer=window.setInterval(()=>{if(!document.hidden)void refresh();},1400);
    return()=>window.clearInterval(timer);
  },[active,pending,controlPending,refresh]);

  async function feedback(){
    if(locked||active||inflight.current||!receipt?.plan||!receipt.dialogue||receipt.queuePaused)return;
    const local=readComposer(id,commit,revision);
    if(local.creating||local.pending||local.feedbackPending&&local.feedbackPending.reviewId!==reviewId)return;
    const old=local.feedbackPending,message=reviewFeedbackText(local,reviewId).trim();
    if(!old&&(!samePlan||!message||message.length>2000||(receipt.dialogue.requests?.length||0)>=8))return;
    const attempt:ReviewFeedbackAttempt=old||{reviewId,requestId:crypto.randomUUID(),expectedPlanRevision:receipt.plan.revision,
      expectedPlanSha256:receipt.plan.sha256,message};
    inflight.current=true;setSending(true);setError('');
    try{
      const next={...withReviewFeedbackText(local,reviewId,attempt.message),feedbackPending:attempt,
        ...(local.acceptedPlan?.reviewId===reviewId?{acceptedPlan:undefined,skipPlan:undefined}:{})};
      if(!save(next))throw Error('无法保存反馈编号，本次未调用模型。');
      const view=await sendIterationFeedback(id,attempt);
      if(!alive.current)return;
      const updated=visibleReceipts(view,id,commit,revision).find(r=>r.id===reviewId&&r.baseline.generation===baseline.generation);
      if(!updated?.dialogue?.requests?.some(q=>q.requestId===attempt.requestId))throw Error('尚未确认反馈受理。点击核对原反馈将使用同一编号。');
      receive(updated);
    }catch(e){
      if(!alive.current)return;
      if(e instanceof HttpOperationError&&(e.status===400||e.status===409&&e.code==='iteration_review_plan_stale')){
        update(d=>d.feedbackPending?.requestId===attempt.requestId?{...d,feedbackPending:undefined}:d);onPlanUpdate();
      }
      setError(textError(e));
    }finally{inflight.current=false;if(alive.current){setSending(false);void reload();onPlanUpdate();}}
  }
  async function configure(){
    if(locked||active||pending||sending||configuring||!samePlan||!receipt?.plan||imported)return;
    setConfiguring(true);setError('');
    try{
      // Re-read both authoritative surfaces before pinning the plan. Another
      // window may already have revised or imported this exact document.
      const [project,view]=await Promise.all([readMeetingIterationPlans(meetingId),readIterationReview(id)]);
      if(!alive.current)return;
      const latest=visibleReceipts(view,id,commit,revision).find(r=>r.id===reviewId&&r.baseline.generation===baseline.generation);
      const persisted=project.meetingId===meetingId?project.editions.find(e=>e.reviewId===reviewId&&e.sourceRunId===id&&sameBase(e.baseline,id,commit,revision)&&e.baseline.generation===baseline.generation):undefined;
      const exact=latest?.status==='completed'&&latest.dialogue?.sessionId===reviewId&&latest.dialogue.status!=='running'&&
        latest.plan?.artifactReady===true&&persisted?.plan.artifactReady===true&&!!persisted.markdown?.trim()&&
        latest.plan.sha256===edition.plan.sha256&&latest.plan.revision===edition.plan.revision&&
        persisted.plan.sha256===edition.plan.sha256&&persisted.plan.revision===edition.plan.revision;
      if(!exact||visibleReceipts(view,id,commit,revision).some(hasPendingReviewWork)){
        void reload();onPlanUpdate();throw Error('当前方案已换版或正在处理，核对最新落盘方案后再采纳。');
      }
      if(persisted!.adoptions?.some(a=>a.planRevision===edition.plan.revision&&a.planSha256===edition.plan.sha256)){
        onPlanUpdate();throw Error('本版已导入，请查看原有运行。');
      }
      const local=readComposer(id,commit,revision);
      if(local.creating||local.pending||local.feedbackPending)throw Error('仍有待核对的原请求，本次不会新建配置。');
      if(!save({...local,step:2,receiptId:reviewId,directOnly:undefined,team:local.team||iterationTeam(view.previousTeam),skipPlan:undefined,
        acceptedPlan:{reviewId,planRevision:latest!.plan!.revision,planSha256:latest!.plan!.sha256,title:latest!.plan!.title,summary:latest!.plan!.summary}}))
        throw Error('无法保存采纳状态，尚未打开执行配置。');
      navigate('/runs/'+encodeURIComponent(id)+'?'+new URLSearchParams({iterate:'1',iterationReview:reviewId,iterationConfigure:'1'}));
    }catch(e){if(alive.current)setError(textError(e));}
    finally{if(alive.current)setConfiguring(false);}
  }
  function controlView(view:IterationReviewView){
    const updated=visibleReceipts(view,id,commit,revision).find(r=>r.id===reviewId);
    if(updated)receive(updated);
    void refresh();onPlanUpdate();
  }
  const operationLocked=blocked||!receipt||stale||staleEdition||sending||configuring||pending;
  const copiedLegacy=draft.text.trim()&&[receipt?.focus,...(receipt?.feedbackQueue||[]).map(q=>q.message),...(receipt?.dialogue?.turns||[]).filter(t=>t.role==='user').map(t=>t.text)].some(v=>v?.trim()===draft.text.trim());
  if(loading)return <aside className="project-plan-dialogue iteration-composer" data-plan-dialogue><Notice tone="loading">正在核对原审查会话…</Notice></aside>;
  if(!receipt||!receipt.dialogue||receipt.dialogue.sessionId!==reviewId)return <aside className="project-plan-dialogue iteration-composer" data-plan-dialogue>
    <Notice tone="warning">当前落盘计划的原审查会话暂不可读取。不会另开模型会话。<Button size="sm" variant="ghost" onClick={()=>void reload()}>重试</Button></Notice></aside>;
  return <aside className="project-plan-dialogue iteration-composer" data-plan-dialogue data-review-id={reviewId}>
    <IterationReviewChat key={reviewId} receipt={receipt} working={active||sending} locked={locked||configuring}
      pending={pending} feedback={reviewFeedbackText(draft,reviewId)} error={error}
      onEdit={value=>{if(!operationLocked&&!update(d=>withReviewFeedbackText(d,reviewId,value)))setError('无法保存未发送反馈。');}}
      onSend={()=>void feedback()} controlLocked={!!operationLocked} manualDraft={copiedLegacy?'':draft.text}
      onReviewView={controlView} onReviewRefresh={()=>{void refresh();onPlanUpdate();}}
      onReviewLocalChange={()=>controlsChanged(n=>n+1)}
      onInvalidatePlan={()=>update(d=>({...d,acceptedPlan:undefined,skipPlan:undefined,directOnly:undefined}))}/>
    {(!samePlan||stale||staleEdition||blocked)&&<div className="project-dialogue-note" role="status">
      {blocked?'同一基线另有待核对请求，返回原迭代配置处理。':stale||staleEdition?'连接暂不可核验，交流已暂停。':'原会话已返回更新，正在核对最新落盘计划。'}
      <Button variant="ghost" size="sm" onClick={()=>{void reload();onPlanUpdate();}}><RefreshCcw size={13}/>刷新</Button>
    </div>}
    {unapplied>0&&!active&&<p role="status" className="ir-queue-unapplied">{unapplied} 条要求未纳入，可重试或采纳现版。</p>}
    <footer className="project-dialogue-footer">
      <span>{imported?'当前修订已导入独立运行':exactSelected?'已采纳':'待采纳'}</span>
      {imported?<Button size="sm" variant="secondary" onClick={()=>navigate('/runs/'+encodeURIComponent(imported.runId))}>查看该运行<ArrowRight size={14}/></Button>:
        <Button size="sm" type="button" data-reader-adopt disabled={locked||active||pending||sending||configuring} onClick={()=>void configure()}>{configuring?'正在核对…':exactSelected?'配置下一轮':'采纳并配置下一轮'}<ArrowRight size={14}/></Button>}
    </footer>
  </aside>;
}
