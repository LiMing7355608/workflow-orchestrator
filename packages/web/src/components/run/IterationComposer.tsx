import { sourceEnabledByDefault } from '../../../../core/src/application-intent';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, BookOpenText, Check, ChevronDown, ChevronRight, Info, GitBranch, GitCommitHorizontal, LoaderCircle, SearchCheck, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { WorkflowRunDetail } from '../../types/workflow';
import { fetchAgents, fetchRunDetail, fetchRuntime, HttpOperationError, startRunIteration } from '../../lib/api';
import {
  checkedSuggestions, confirmReviewFeedback, hasPendingReviewWork, readReviewOperation, effortText, freezeDraftIntent, generateIterationReview, locateIterationPlan, reviewFeedbackText, withReviewFeedbackText, iterationGoal, iterationTeam, planSelection, sendIterationFeedback, readComposer, readIterationReview, reviewTime,
  sameBase, storeComposer, visibleReceipts, type ComposerDraft, type IterationReceipt, type IterationReviewView, type IterationSuggestion, type ReviewRoute, type ReviewAttempt, type IterationTeam, type ReviewFeedbackAttempt, type ReviewControlIntent,
} from '../../lib/iteration-review';
import { Button } from '../ui/Button';
import { RoundedSelect } from '../ui/RoundedSelect';
import { Segmented } from '../ui/Segmented';
import { Field } from '../ui/Field';
import { RunPlannerFields } from './RunPlannerFields';
import { ReviewControls } from './ReviewControls';
import { IterationPlanDesk, ReviewModelIdentity } from './IterationPlanDesk';
import { ModelGrantEditor } from './ModelGrantEditor';
import { AgentModelField, canSelectModel } from '../agents/AgentModelField';
import { explicitReviewTransport, explicitReviewSelectionError, reviewDepths } from '../../lib/review-explicit-model';
import { grantReadiness } from '../../lib/model-grants';
import { useApiResource } from '../../lib/use-api';
import { modelConnection, modelPresentation } from '../../lib/model-presentation';
import './iteration-composer.css';

type Baseline = {commit?: string; revision?: string};
interface Props {run: WorkflowRunDetail; baseline?: Baseline; titleId:string; initialReviewId?:string; initialConfigure?:boolean; onClose:()=>void; onBusy:(busy:boolean)=>void; onCreated:(id:string)=>void}
const statusText:Record<IterationReceipt['status'],string>={running:'审查中',completed:'已完成',failed:'失败',interrupted:'已中断',cancelled:'已终止'};
const errorText = (err:unknown) => err instanceof Error ? err.message : '未能连接本机服务，请重试。';
const routeText = (r:ReviewRoute) => modelConnection(r.model,r.transport==='opencode'||r.agentId==='opencode'?'OpenCode CLI':r.transport==='http-model'?'模型 API · '+r.label:r.label||r.agentId);
const verified = (s:IterationSuggestion) => s.evidence?.some(e=>e.verified);
function SuggestionRow({item,selected,onChange,disabled}:{item:IterationSuggestion;selected:boolean;onChange:()=>void;disabled:boolean}) {
  const [show,setShow]=useState(false);
  const detailsId=useId(), checkId=useId(), descId=useId();
  return <article className={'ir-suggestion'+(selected?' ir-picked':'')} data-suggestion={item.id}>
    <div className="ir-suggestion-row">
      <input id={checkId} type="checkbox" checked={selected} disabled={disabled} onChange={onChange} aria-label={'采用建议：'+item.title} aria-describedby={descId}/>
      <div className="ir-item-copy">
        <div className="ir-badges"><span className={'ir-priority ir-'+item.priority.toLowerCase()}>{item.priority}</span><span>{item.category}</span>
          <span className="ir-evidence-state">{verified(item)?'有文件依据':'待核实'}</span></div>
        <label className="ir-item-title" htmlFor={checkId}>{item.title}</label>
        <p id={descId}>{item.problem || item.rationale}</p>
      </div>
      <button type="button" className="ir-disclose" aria-label={(show?'收起':'查看')+item.title+'的证据与验收'} aria-controls={detailsId} aria-expanded={show} onClick={()=>setShow(v=>!v)}>
        {show?<ChevronDown size={15}/>:<ChevronRight size={15}/>}</button>
    </div>
    {show && <div id={detailsId} className="ir-evidence"><dl>
      {item.rationale && <><dt>优化理由</dt><dd>{item.rationale}</dd></>}
      <dt>文件依据</dt><dd>{item.evidence?.length ? <ul>{item.evidence.map((e,i)=><li key={i}>
        <code>{e.path}{e.line?':'+e.line:''}</code><span className="ir-proof-mark">{e.verified?'已核对':'未核实'}</span>{e.quote&&<blockquote>{e.quote}</blockquote>}</li>)}</ul> : '尚无已核实的文件依据，采用前请复核。'}</dd>
      <dt>验收条件</dt><dd>{item.acceptance}</dd>
    </dl></div>}
  </article>;
}
export function IterationComposer({run,baseline,titleId,initialReviewId,initialConfigure,onClose,onBusy,onCreated}:Props) {
  const {id}=run, commit=baseline?.commit,revision=baseline?.revision;
  const navigate=useNavigate();
  const [openingPlan,setOpeningPlan]=useState(false),[planLinkError,setPlanLinkError]=useState('');
  const [draft,rawSetDraft]=useState(()=>{
    const existing=readComposer(id,commit,revision);
    if(!initialReviewId||existing.creating||existing.pending||existing.feedbackPending)return existing;
    return {...existing,step:initialConfigure&&existing.step===2&&existing.acceptedPlan?.reviewId===initialReviewId?2 as const:1 as const,receiptId:initialReviewId,directOnly:undefined,
      ...(existing.acceptedPlan?.reviewId===initialReviewId?{}:{acceptedPlan:undefined,skipPlan:undefined})};
  }), draftRef=useRef(draft);
  const [expanded,setExpanded]=useState(true);
  const [,bumpControls]=useState(0);
  const step=draft.creating?2:(draft.step||1);
  const {data:agents,loading:loadingAgents,reload:reloadAgents}=useApiResource(fetchAgents,[]);
  const {data:runtime,loading:loadingRuntime}=useApiResource(fetchRuntime,null);
  const usableAgents=useMemo(()=>agents.filter(a=>a.enabled&&a.availability!=='missing').sort((a,b)=>Number(b.availability==='ready')-Number(a.availability==='ready')),[agents]);
  const [reviewModelReady,setReviewModelReady]=useState(false);
  const body=useRef<HTMLDivElement>(null);

  const [view,setView]=useState<IterationReviewView>(), [readError,setReadError]=useState(''), [sendError,setSendError]=useState(''),[submitError,setSubmitError]=useState('');
  const [feedbackSending,setFeedbackSending]=useState(false),[feedbackError,setFeedbackError]=useState('');
  const [requesting,setRequesting]=useState(false), [submitting,setSubmitting]=useState(false), [tick,setTick]=useState(0);
  const epoch=useRef(0), alive=useRef(true), sending=useRef(false), feedbackInFlight=useRef(false),creating=useRef(false);
  const reviewId=useId(), manualId=useId(), historyField=useId(),focusId=useId();
  function change(fn:(old:ComposerDraft)=>ComposerDraft) {
    const next=fn(draftRef.current);draftRef.current=next;rawSetDraft(next);return storeComposer(id,commit,revision,next);
  }
  function accept(next:IterationReviewView){
    if(!next || !Array.isArray(next.reviewers))throw Error('本机服务未提供本版的独立审查接口。');
    setView(next);setReadError('');
    const pending=draftRef.current.pending;
    const confirmed=pending && visibleReceipts(next,id,commit,revision).find(r=>r.id===pending.requestId && ('reviewerId' in pending ? r.reviewer.id===pending.reviewerId : r.reviewer.agentId===pending.agentId&&r.reviewer.model===pending.model&&r.reviewer.reasoningEffort===pending.reasoningEffort)&&((r.focus||'')===(pending.focus||'')));
    if(confirmed) {change(d=>({...d,pending:undefined,receiptId:confirmed.id,acceptedPlan:undefined,skipPlan:undefined,directOnly:undefined}));setSendError('');}
    const feedback=draftRef.current.feedbackPending;
    if(feedback){
      const updated=visibleReceipts(next,id,commit,revision).find(r=>r.id===feedback.reviewId);
      if(updated?.dialogue?.requests?.some(q=>q.requestId===feedback.requestId)){
        change(d=>confirmReviewFeedback(d,updated));setFeedbackError('');
      }
    }
    const current=draftRef.current;
    if(initialConfigure&&current.step===2&&!current.creating&&current.acceptedPlan){
      const selected=visibleReceipts(next,id,commit,revision).find(r=>r.id===current.acceptedPlan?.reviewId);
      if(!planSelection(selected,current.acceptedPlan,current.picks[current.acceptedPlan.reviewId]||[])){
        change(d=>({...d,step:1}));setSubmitError('采用的计划已换版或尚未核对，请采纳最新落盘计划再配置。');
      }
    }
  }
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;epoch.current++;};},[]);
  useEffect(()=>{
    const sync=(event:StorageEvent)=>{
      if(event.storageArea!==localStorage||event.key!=='orchestrator.iteration-composer.v1:'+JSON.stringify([id,commit||null,revision||null]))return;
      const current=readComposer(id,commit,revision);draftRef.current=current;rawSetDraft(current);setTick(n=>n+1);
    };
    window.addEventListener('storage',sync);return()=>window.removeEventListener('storage',sync);
  },[id,commit,revision]);
  useEffect(()=>{
    if(!expanded || !commit || !revision)return;
    let done=false, timer:ReturnType<typeof setTimeout>|undefined, failures=0;
    const load=async()=>{
      const stamp=++epoch.current;
      try{
        const next=await readIterationReview(id);
        if(done||stamp!==epoch.current)return;
        accept(next);failures=0;
        if([next.review,...(next.reviews||[])].some(r=>hasPendingReviewWork(r)||(r&&readReviewOperation(r).pending)))timer=setTimeout(load,1400);
      }catch(e){
        if(done||stamp!==epoch.current)return;
        setReadError(errorText(e));
        // A dropped poll never means the paid call failed. Only poll/refresh the saved receipt.
        if(failures++<2)timer=setTimeout(load,2200*failures);
      }
    };
    void load();return()=>{done=true;if(timer)clearTimeout(timer);};
  },[id,commit,revision,expanded,tick]); // the server is the source of truth; opening sends no model request
  const receipts=visibleReceipts(view,id,commit,revision);
  const receipt=(draft.receiptId && receipts.find(r=>r.id===draft.receiptId)) || receipts[0] || undefined;
  const currentPicks=checkedSuggestions(receipt,receipt&&draft.picks[receipt.id]||[]);
  const missingPicks=!!draft.receiptId&&!!draft.picks[draft.receiptId]?.length&&(!receipt||receipt.id!==draft.receiptId||
    currentPicks.length!==(draft.picks[draft.receiptId]?.length||0));
  const matching=sameBase(view?.baseline,id,commit,revision);
  const active=receipts.some(hasPendingReviewWork);
  const calling=receipts.some(r=>r.status==='running'||r.dialogue?.status==='running'||!!r.activeRequestId);
  const controlPending=receipts.some(r=>!!readReviewOperation(r).pending);
  const directOnly=draft.directOnly===true&&!active&&!controlPending&&!draft.pending&&!draft.feedbackPending;
  const executionText=directOnly?draft.text:'';
  const frozen=draft.creating;
  const candidates=view?.reviewAgents||[];
  const chosen=draft.reviewSelection;
  const agent=usableAgents.find(a=>a.id===chosen?.agentId&&candidates.some(c=>c.agentId===a.id&&!c.reason));
  const explicitRoute=explicitReviewTransport(candidates.find(c=>c.agentId===agent?.id&&!c.reason)?.transport);
  const explicitError=explicitRoute&&explicitReviewSelectionError(explicitRoute,chosen?.model||'',chosen?.reasoningEffort);
  const reviewBusy=!!frozen||!!draft.pending||!!draft.feedbackPending||controlPending||active||requesting||submitting||feedbackSending;
  const canSend=!!(!frozen&&matching&&view?.eligible&&!active&&!controlPending&&!requesting&&!submitting&&!feedbackSending&&!draft.feedbackPending&&
    (draft.pending||(agent&&chosen?.model&&(explicitRoute?!explicitError:reviewModelReady))));
  const team=draft.team||frozen?.configuration||iterationTeam();
  const requireSource = Boolean(run.applicationGate) || (team.requireApplication ?? sourceEnabledByDefault(executionText));
  const verifyFiles = Boolean(run.artifactGate) || (team.verifyDeliveryFiles ?? true);
  const teamError=loadingAgents||loadingRuntime?'正在读取本机配置…':!runtime?'本地编排服务未连接。':
    !usableAgents.some(a=>a.id===team.plannerAgentId)?'请选择 PM 编排器。':
    canSelectModel(usableAgents.find(a=>a.id===team.plannerAgentId))&&!team.planModel?'请选择编排器的具体模型。':grantReadiness(team.modelGrants,usableAgents);
  const selectedPlan=directOnly?undefined:planSelection(receipt,draft.acceptedPlan,currentPicks);
  const planVersionBlocked=!directOnly&&(!!(draft.acceptedPlan&&!selectedPlan)||(!!receipt?.plan&&currentPicks.length>0&&!selectedPlan));
  const planBusy=!!draft.feedbackPending||feedbackSending||active||controlPending;
  const canAdoptPlan=!!receipt?.plan&&receipt.status==='completed'&&receipt.plan.artifactReady!==false&&!planBusy&&!frozen&&!selectedPlan;
  const planNeedsDecision=!directOnly&&!!receipt?.plan&&!selectedPlan&&!draft.skipPlan;
  const canAdvance=!!(run.status==='completed'&&!run.recoveryIssue&&commit&&revision&&!planBusy&&!planVersionBlocked&&!planNeedsDecision&&((directOnly||!missingPicks)&&iterationGoal(executionText,directOnly?0:currentPicks.length,!!selectedPlan))&&!requesting);
  const canCreate=!!(run.status==='completed'&&!run.recoveryIssue&&commit&&!submitting&&!requesting&&
    (frozen||(!teamError&&canAdvance)));
  const workspaceRoot=view?.workspaceRoot||((run as WorkflowRunDetail&{workspaceRoot?:string}).workspaceRoot??'');
  function showStep(next:1|2) {
    if(frozen||submitting||next===2&&!canAdvance)return;
    change(d=>({...d,step:next,...(next===2&&!d.team?{team:iterationTeam(view?.previousTeam||{
      plannerAgentId:run.coordinator?.agentId,planModel:run.coordinator?.model,modelGrants:run.modelGrants})}:{})}));
    body.current?.scrollTo({top:0});
  }
  function changeTeam(next:Partial<IterationTeam>){if(!frozen)change(d=>({...d,team:{...team,...next}}));}
  async function request(){
    if(!canSend||!commit||!revision||sending.current)return;
    sending.current=true;setRequesting(true);setSendError('');epoch.current++;
    try{
      const focus=draftRef.current.reviewFocus?.trim();
      const attempt:ReviewAttempt=draftRef.current.pending||{requestId:crypto.randomUUID(),...draftRef.current.reviewSelection!,...(focus?{focus}:{})};
      if(!change(d=>({...d,pending:attempt,acceptedPlan:undefined,skipPlan:undefined})))throw Error('无法保存独立审查请求编号，本次未调用模型。');
      const requestId=attempt.requestId;
      const next=await generateIterationReview(id,{...attempt,expectedCommit:commit,deliveryRevision:revision});
      if(!alive.current)return;
      accept(next);
      if(!visibleReceipts(next,id,commit,revision).some(r=>r.id===requestId))throw Error('服务尚未返回对应的审查回执。');
    }catch(e){
      if(!alive.current)return;
      if(e instanceof HttpOperationError && e.status>=400 && e.status<500 && e.status!==408)change(d=>({...d,pending:undefined}));
      setSendError(errorText(e));
    }finally{
      sending.current=false;
      if(alive.current){setRequesting(false);setTick(n=>n+1);}
    }
  }
  function adoptPlan(){
    if(!receipt?.plan||receipt.status!=='completed'||receipt.plan.artifactReady===false||planBusy||frozen)return;
    change(d=>({...d,receiptId:receipt.id,skipPlan:undefined,directOnly:undefined,acceptedPlan:{reviewId:receipt.id,planRevision:receipt.plan!.revision,planSha256:receipt.plan!.sha256,title:receipt.plan!.title,summary:receipt.plan!.summary}}));
  }
  async function feedback(){
    if(!receipt?.plan||!receipt.dialogue||frozen||feedbackInFlight.current||feedbackSending||active||controlPending||receipt.queuePaused)return;
    const latest=readComposer(id,commit,revision);
    // Another reader window can have saved an unresolved request. Never dispatch
    // a second request for that baseline or redirect it to another conversation.
    if(latest.creating||latest.pending||latest.feedbackPending&&latest.feedbackPending.reviewId!==receipt.id)return;
    if(latest.feedbackPending){draftRef.current=latest;rawSetDraft(latest);}
    const message=reviewFeedbackText(draftRef.current,receipt.id).trim();
    const old=draftRef.current.feedbackPending;
    if(old&&old.reviewId!==receipt.id)return;
    if(!old&&(!message||message.length>2000||(receipt.dialogue.requests?.length||0)>=8))return;
    const attempt:ReviewFeedbackAttempt=old||{reviewId:receipt.id,requestId:crypto.randomUUID(),expectedPlanRevision:receipt.plan.revision,
      expectedPlanSha256:receipt.plan.sha256,message:message!};
    feedbackInFlight.current=true;setFeedbackSending(true);setFeedbackError('');epoch.current++;
    try{
      if(!change(d=>({...withReviewFeedbackText(d,receipt.id,attempt.message),feedbackPending:attempt,acceptedPlan:undefined,skipPlan:undefined})))throw Error('无法保存反馈编号，本次未调用模型。');
      const next=await sendIterationFeedback(id,attempt);if(!alive.current)return;
      accept(next);
      if(!visibleReceipts(next,id,commit,revision).find(r=>r.id===attempt.reviewId)?.dialogue?.requests?.some(q=>q.requestId===attempt.requestId))
        throw Error('尚未确认反馈是否受理。请用原编号核对，避免重复请求。');
    }catch(e){
      if(!alive.current)return;
      if(e instanceof HttpOperationError&&(e.status===400||e.status===409&&e.code==='iteration_review_plan_stale')){
        // Backend rejects the stale plan or malformed new request before dispatch.
        change(d=>({...d,feedbackPending:undefined}));setTick(t=>t+1);
      }
      setFeedbackError(errorText(e));
    }finally{feedbackInFlight.current=false;if(alive.current){setFeedbackSending(false);setTick(n=>n+1);}}
  }
  async function openPlanReader(){
    if(!receipt?.plan||receipt.plan.artifactReady!==true||receipt.status!=='completed'||openingPlan||feedbackSending||requesting||submitting)return;
    setOpeningPlan(true);setPlanLinkError('');
    try{
      const ids=new Set<string>();let current:WorkflowRunDetail|undefined=run;
      const visited=new Set<string>();
      for(let count=0;current&&count<16&&!visited.has(current.id);count++){
        visited.add(current.id);if(current.sourceMeetingId)ids.add(current.sourceMeetingId);
        for(const source of current.sourceMeetingIds||[])ids.add(source);
        if(ids.size||!current.iteration?.parentRunId)break;
        const parent:string=current.iteration.parentRunId;
        const next=await fetchRunDetail(parent);current=next&&next.id===parent?next:undefined;
      }
      const link=await locateIterationPlan([...ids],receipt);
      if(!alive.current)return;
      if(!link){setPlanLinkError('尚未核对到同一项目记录的当前落盘计划，请刷新审查结果后重试。');setTick(n=>n+1);return;}
      // Persist all wizard inputs before leaving; the reader shares the same
      // receipt and baseline. Navigation itself is always read-only.
      if(!change(d=>({...d,receiptId:receipt.id})))throw Error('无法保存当前迭代草稿，暂不离开。');
      onClose();navigate(link);
    }catch(e){if(alive.current)setPlanLinkError(errorText(e));}
    finally{if(alive.current)setOpeningPlan(false);}
  }
  function controlView(next:IterationReviewView,intent?:ReviewControlIntent){
    accept(next);
    if(intent?.kind==='remove'&&receipt){
      const fallback=visibleReceipts(next,id,commit,revision)[0];
      change(d=>{const picks={...d.picks};delete picks[receipt.id];return {...d,receiptId:fallback?.id||'',picks,
        ...(d.acceptedPlan?.reviewId===receipt.id?{acceptedPlan:undefined}:{}),skipPlan:undefined};});
    }
  }
  function editReview(text:string){if(receipt)change(d=>withReviewFeedbackText(d,receipt.id,text));}
  const copiedLegacy=draft.text.trim()&&[receipt?.focus,...(receipt?.feedbackQueue||[]).map(q=>q.message),...(receipt?.dialogue?.turns||[]).filter(t=>t.role==='user').map(t=>t.text)].some(v=>v?.trim()===draft.text.trim());
  const controlProps={
    controlLocked:!!frozen||submitting||requesting||!!draft.pending||feedbackSending||!!draft.feedbackPending,
    manualDraft:copiedLegacy?'':draft.text,
    onReviewView:controlView,
    onReviewRefresh:()=>setTick(n=>n+1),
    onReviewLocalChange:()=>bumpControls(n=>n+1),
    onInvalidatePlan:()=>change(d=>({...d,acceptedPlan:undefined,skipPlan:undefined,directOnly:undefined})),
  };
  async function create(event:FormEvent){
    event.preventDefault();if(step===1){showStep(2);return;}if(!canCreate||creating.current)return;
    creating.current=true;setSubmitting(true);onBusy(true);setSubmitError('');
    try{
      const selection=selectedPlan||(!directOnly&&receipt && !receipt.plan&&currentPicks.length ? {reviewId:receipt.id,suggestionIds:currentPicks}:undefined);
      const intent=draftRef.current.creating || freezeDraftIntent(crypto.randomUUID(),executionText,selection,{...team,requireApplication:requireSource,verifyDeliveryFiles:verifyFiles});
      // An interrupted render or desktop restart must retain the exact same model-triggering request.
      // Do not send a new draft request if we cannot persist its replay key first.
      if(!change(d=>({...d,creating:intent}))) {
        setSubmitError('无法保存草案请求编号；本次没有发送，请先恢复本机浏览器存储再重试。');
        return;
      }
      const next=await startRunIteration(id,intent.goal,commit,intent.selection,intent.requestId,intent.configuration,revision);
      if(!next?.id)throw Error('服务未返回下一轮草案编号。');
      if(alive.current){storeComposer(id,commit,revision,null);onCreated(next.id);}
    }catch(e){
      if(alive.current){
        // 400 means parameter validation failed before creation. 409/5xx/transport failure
        // are not proof that the inherited PM has not already been dispatched.
        if(e instanceof HttpOperationError && e.status===400)change(d=>({...d,creating:undefined}));
        if(e instanceof HttpOperationError && e.status===409&&e.code==='iteration_review_selection'){
          change(d=>({...d,creating:undefined,step:1,acceptedPlan:undefined,skipPlan:undefined}));
          setTick(n=>n+1);setExpanded(true);body.current?.scrollTo({top:0});
        }
        setSubmitError(errorText(e));
      }
    }
    finally{creating.current=false;if(alive.current){setSubmitting(false);onBusy(false);}}
  }
  const labelGeneration=run.iteration?.generation || 1;
  const packed=!!(commit&&revision);

  return <form className="ir-form" onSubmit={create}>
    <header className="ir-head">
      <span className="ir-icon ir-branch"><GitBranch size={20}/></span>
      <div><h2 id={titleId}>开始下一轮</h2></div>
      <button className="ir-close" type="button" onClick={onClose} disabled={submitting} aria-label="关闭下一轮规划" title={active?'关闭窗口不会停止后台审查':'关闭'}><X size={17}/></button>
    </header>
    <div className="ir-steps" aria-label="迭代步骤"><button type="button" aria-current={step===1?'step':undefined} disabled={!!frozen||submitting} onClick={()=>showStep(1)}><b>01</b> 优化审查</button><ChevronRight size={14}/><button type="button" aria-current={step===2?'step':undefined} disabled={!!frozen||!canAdvance||submitting} onClick={()=>showStep(2)}><b>02</b> 执行配置</button></div>
    <div className="ir-body" ref={body}>
      <details className="ir-baseline"><summary>
        <GitCommitHorizontal size={16} aria-hidden="true"/>
        <span className="ir-baseline-copy"><span className="ir-caption">交付基线 · 第 {labelGeneration} 轮</span><strong>{run.title}</strong></span>
        {commit && <code>{commit.slice(0,8)}</code>}<ChevronDown className="ir-caret" size={14} aria-hidden="true"/>
      </summary><dl>
        <dt>原运行</dt><dd>{run.id}</dd>
        {revision&&<><dt>交付修订</dt><dd>{revision}</dd></>}
        {commit&&<><dt>完整提交</dt><dd>{commit}</dd></>}
        <dt>沿用设置</dt><dd>精确集成版本及项目目录。执行模型将在下一步重新选择。{run.artifactGate?'保留已冻结的交付验收规则。':''}</dd>
      </dl></details>
      {(!baseline||!commit)&&<p role="alert" className="ir-warn">此旧版记录缺少可核验的集成提交，暂不能安全创建草案，请先核对上一版交付。</p>}
      {step===1&&<>{!directOnly&&<section className={'ir-review'+(expanded?' ir-open':'')} aria-label="独立审查">
        <button type="button" className="ir-review-head" onClick={()=>setExpanded(e=>!e)} aria-controls={reviewId} aria-expanded={expanded}>
          <span className="ir-icon ir-search"><SearchCheck size={18}/></span>
          <span className="ir-section-copy"><strong>独立审查与迭代方案 <small>可选</small></strong></span>
          <span className="ir-review-action">{!expanded&&active?(calling?'审查中':'后续待处理'):null}<ChevronDown size={14}/></span>
        </button>
        {expanded&&<div id={reviewId} className="ir-review-content">
          {!packed ? <p className="ir-feedback">旧版交付缺少可核验的修订号，可选择不经审查直接配置。</p> :
          !view && !readError ? <p role="status" className="ir-inline"><LoaderCircle size={14} className="ir-spin"/>读取可用审查人…</p> : null}
          {readError&&<div className="ir-feedback" role="status">{readError} <button type="button" onClick={()=>setTick(n=>n+1)}>重新读取</button></div>}
          {view && <>
            {matching&&view.eligible&&!active&&<details className="ip-route-options" open={!receipt&&!active}><summary>{receipt?'另启审查':'审查配置'}</summary><div className="ir-review-picker" data-iteration-review-route>
              <label className="block">Agent / CLI
                <RoundedSelect aria-label="独立审查 Agent" value={chosen?.agentId||''} disabled={reviewBusy}
                  className="studio-control w-full" onChange={e=>{
                    setReviewModelReady(false);change(d=>({...d,reviewSelection:{agentId:e.target.value,model:''}}));setSendError('');
                  }}>
                  <option value="">选择客户端</option>
                  {candidates.filter(c=>!c.reason&&usableAgents.some(a=>a.id===c.agentId)).map(c=><option key={c.agentId} value={c.agentId}>{c.label}</option>)}
                </RoundedSelect>
              </label>
              {agent&&<div className="min-w-0 space-y-2">
                <AgentModelField key={agent.id+':'+(explicitRoute||'directory')} agent={agent} label="独立审查模型" value={chosen?.model||''}
                  disabled={reviewBusy} workspaceRoot={workspaceRoot} grantMode={explicitRoute?'explicit':'directory'} onGrantReady={explicitRoute?undefined:setReviewModelReady}
                  reasoning={explicitRoute?undefined:{value:chosen?.reasoningEffort,onChange:value=>change(d=>({...d,reviewSelection:{...chosen!,reasoningEffort:value}}))}}
                  onChange={model=>{setReviewModelReady(false);change(d=>({...d,reviewSelection:{agentId:agent.id,model}}));}}/>
                {explicitRoute&&<><label className="block">
                  <span className="block text-xs text-muted">思考深度</span>
                  <RoundedSelect aria-label="独立审查模型思考深度" className="studio-control w-full" disabled={reviewBusy||!chosen?.model}
                    value={chosen?.reasoningEffort||''} onChange={e=>change(d=>({...d,reviewSelection:{...chosen!,reasoningEffort:e.target.value||undefined}}))}>
                    <option value="">客户端默认</option>
                    {explicitRoute==='qoder-review'&&reviewDepths.map(depth=><option key={depth} value={depth}>{effortText(depth)} · {depth}</option>)}
                  </RoundedSelect>
                </label>
                <p className="text-[11px] text-muted">{explicitRoute==='qoder-review'?'启动前由原生目录核验所选模型及档位。':'使用精确模型，思考深度沿用客户端默认。'}</p>
                {chosen?.model&&explicitError&&<p className="text-[11px] text-warning" role="status">{explicitError}</p>}</>}
              </div>}
              {draft.pending&&!chosen&&<p className="ir-feedback">上次请求尚未确认，请核对原审查回执。</p>}
              {!active&&<div className="ir-review-focus">
                <label htmlFor={focusId}>审查重点 <small>选填</small></label>
                <textarea id={focusId} data-review-focus rows={2} maxLength={2000} placeholder="输入审查要求（留空则全面审查）" value={draft.pending?.focus??draft.reviewFocus??''}
                  disabled={reviewBusy} onChange={e=>change(d=>({...d,reviewFocus:e.target.value}))}/>
                {draft.text.trim()&&!draft.reviewFocus?.trim()&&<div><Button type="button" size="sm" variant="ghost" disabled={reviewBusy} onClick={()=>change(d=>({...d,reviewFocus:d.text.slice(0,2000)}))}>沿用此前需求草稿</Button></div>}
              </div>}
              <div className="ir-start-actions"><details className="ir-cost"><summary><Info size={14}/>审查范围与额度</summary><p>只读签收快照，不修改原版。{chosen?.agentId==='codex'?'可检索并按行阅读签收代码，沿用 Codex 原生个人指令；不访问其他文件或外部工具。':'读取签收计划与脱敏节选；后续可指定相对路径和行号补读。'} 默认覆盖前端、后端及构建交付。点击开始才调用模型，可能消耗额度。</p></details><Button type="button" variant="secondary" size="sm" data-generate-review disabled={!canSend} onClick={request}>
                {requesting||active?<LoaderCircle className="ir-spin" size={14}/>:<SearchCheck size={14}/>}
                {requesting?'提交中':active?'审查中':draft.pending?'核对原审查':receipt?'另启审查':'开始审查'}</Button></div>
            </div></details>}
            {(!matching||!view.eligible||!candidates.some(c=>!c.reason))&&<p className="ir-feedback">{!matching?'无法核对当前交付基线。':view.reason||'此版本没有可安全调用的独立审查客户端。'}</p>}
            {!active&&!receipt?.plan&&candidates.some(c=>c.reason)&&<details className="ir-unavailable"><summary>不可用的客户端</summary>
              {candidates.filter(c=>c.reason).map(c=><p key={c.agentId}>{c.label}：{c.reason}</p>)}</details>}
            {!active&&!receipt?.plan&&(view.unavailableReviewers?.length||0)>0&&<details className="ir-unavailable"><summary>不可用的审查人（{view.unavailableReviewers!.length}）</summary>
              {view.unavailableReviewers!.map((agent,i)=><p key={i}>{agent.agentId} {agent.model}：{agent.reason}</p>)}</details>}
          </>}
          {sendError&&<p role="alert" className="ir-warn">{sendError}{draft.pending?' 未确认是否已受理，重试将沿用同一请求。':''}</p>}
          {receipts.length>1&&<div className="ir-history"><label htmlFor={historyField}>审查记录</label><select id={historyField} value={receipt?.id||''}
            disabled={!!frozen||submitting||requesting||planBusy||active} onChange={e=>change(d=>({...d,receiptId:e.target.value,acceptedPlan:undefined,skipPlan:undefined}))}>{receipts.map(r=><option key={r.id} value={r.id}>{reviewTime(r.createdAt)} · {r.reviewer.model} · {statusText[r.status]}</option>)}</select></div>}
          {receipt?.plan?.artifactReady===true&&receipt.status==='completed'&&<div className="ir-plan-reader-entry"><Button type="button" size="sm" variant="secondary" data-read-iteration-plan disabled={openingPlan||feedbackSending||requesting||submitting} onClick={()=>void openPlanReader()}><BookOpenText size={15}/>{openingPlan?'核对落盘计划…':'阅读 V'+(labelGeneration+1)+' 计划书'}</Button></div>}
          {planLinkError&&<p role="alert" className="ir-warn">{planLinkError}</p>}
          {receipt?.plan||receipt?.dialogue||receipt?.status==='running'?<IterationPlanDesk receipt={receipt} generation={labelGeneration+1} accepted={draft.acceptedPlan}
            working={active||feedbackSending} locked={!!frozen||submitting||requesting||controlPending||!!draft.pending||!!draft.feedbackPending&&draft.feedbackPending.reviewId!==receipt.id}
            feedback={reviewFeedbackText(draft,receipt.id)} pending={draft.feedbackPending?.reviewId===receipt.id} error={feedbackError}
            onEdit={editReview} onSend={feedback} {...controlProps}>
            {receipt.suggestions.length>0&&<div className="ir-list">{receipt.suggestions.map(item=><SuggestionRow key={receipt.id+':'+item.id}
              item={item} selected={currentPicks.includes(item.id)} disabled={!!frozen||submitting||requesting||planBusy}
              onChange={()=>change(d=>{const old=d.picks[receipt.id]||[];return {...d,receiptId:receipt.id,picks:{...d.picks,[receipt.id]:old.includes(item.id)?old.filter(v=>v!==item.id):[...old,item.id]}};})}/>)}</div>}
            </IterationPlanDesk>:receipt&&<div className="ir-results">
            <div className="ir-results-head"><strong>{receipt.status==='completed'?'历史优化建议':statusText[receipt.status]}</strong>
              {receipt.status==='completed'&&<span>{receipt.suggestions.length} 项</span>}{receipt.mode==='mock'&&<span>模拟回执</span>}</div>
            <div className="ir-meta"><ReviewModelIdentity receipt={receipt} agentId={receipt.reviewer.agentId} model={receipt.reviewer.model} label={receipt.reviewer.label} effort={receipt.reviewer.reasoningEffort}/></div>
            {receipt.status!=='completed'?<><p role="alert" className="ir-warn">{receipt.error||'没有获得有效审查结论。'}</p>
              {!!receipt.incomplete?.missingSections?.length&&<p className="ir-feedback">待补全章节：{receipt.incomplete.missingSections.slice(0,12).join('、')}</p>}
              <ReviewControls key={receipt.id} receipt={receipt} locked={controlProps.controlLocked}
                feedback={reviewFeedbackText(draft,receipt.id)} onEdit={editReview} manualDraft={controlProps.manualDraft}
                onView={controlProps.onReviewView} onRefresh={controlProps.onReviewRefresh} onLocalChange={controlProps.onReviewLocalChange} onInvalidatePlan={controlProps.onInvalidatePlan}/></>:
              receipt.suggestions.length===0?<p role="status" className="ir-feedback">此次历史审查没有提出建议。</p>:
              <div className="ir-list">{receipt.suggestions.map(item=><SuggestionRow key={receipt.id+':'+item.id} item={item} selected={currentPicks.includes(item.id)}
                disabled={!!frozen||submitting||requesting} onChange={()=>change(d=>{const old=d.picks[receipt.id]||[];return {...d,receiptId:receipt.id,picks:{...d.picks,[receipt.id]:old.includes(item.id)?old.filter(v=>v!==item.id):[...old,item.id]}};})}/>)}</div>}
          </div>}
        </div>}
      </section>}
      <div className="ir-direct-route">
        {directOnly?<><div className="ir-direct-heading"><strong>不经审查 · 直接配置</strong><Button type="button" size="sm" variant="ghost" onClick={()=>change(d=>({...d,directOnly:undefined,skipPlan:undefined}))}>返回独立审查</Button></div>
          <div className="ir-manual"><label htmlFor={manualId}>下一轮直接需求</label><textarea id={manualId} rows={2} value={draft.text}
            disabled={!!frozen||submitting} placeholder="仅在跳过独立审查时，直接提供下一轮需求。" onChange={e=>change(d=>({...d,text:e.target.value}))}/></div></>:
          <>{currentPicks.length>0&&<p className="ir-selected" role="status"><Check size={14}/> 已选 {currentPicks.length} 条建议</p>}
          {!frozen&&(missingPicks||planVersionBlocked||planNeedsDecision)&&<p className="ir-warn" role="status">请采纳最新修订。<button type="button" onClick={()=>{setExpanded(true);setTick(n=>n+1);}}>读取审查记录</button>{missingPicks&&<button type="button" onClick={()=>change(d=>({...d,picks:{...d.picks,[d.receiptId]:[]}}))}>清除已失效勾选</button>}</p>}
          {!active&&!controlPending&&!frozen&&!draft.pending&&!draft.feedbackPending&&<Button variant="ghost" size="sm" type="button" data-direct-iteration onClick={()=>change(d=>({...d,directOnly:true,skipPlan:true,acceptedPlan:undefined}))}>跳过审查</Button>}</>}
      </div>
      </>}
      {step===2&&<div className="ir-team" data-iteration-team>
        <div className="ir-team-summary"><strong>本轮执行配置</strong><p>沿用项目及验收规则 · 团队可重选 · 已选 {(frozen?.selection?.suggestionIds.length??(directOnly?0:currentPicks.length))} 条建议</p>
          {(frozen?.selection?.planSha256||draft.acceptedPlan)&&<details className="ip-approved-plan"><summary><Check size={14}/> 已选方案 · 修订 {frozen?.selection?.planRevision??draft.acceptedPlan?.planRevision} · {(frozen?.selection?.planSha256??draft.acceptedPlan?.planSha256)?.slice(0,8)}</summary>
            <strong>{draft.acceptedPlan?.title||'已采纳的完整迭代项目方案'}</strong><p>{draft.acceptedPlan?.summary}</p></details>}
          {!frozen&&(planVersionBlocked||planBusy)&&<p role="alert" className="ir-warn">方案正在修订或版本已经变化，请返回上一步重新核对并采纳，不能提交旧版。</p>}
          <p className="ir-team-goal">{frozen?.goal||iterationGoal(executionText,directOnly?0:currentPicks.length,!!selectedPlan)}</p></div>
        <fieldset disabled={!!frozen||submitting} className="ir-team-fieldset">
          <section className="ir-team-section"><h3>编排器</h3><RunPlannerFields agents={usableAgents} plannerId={team.plannerAgentId} model={team.planModel}
            workspaceRoot={workspaceRoot} disabled={!!frozen||submitting}
            reasoning={{value:team.planReasoning,onChange:v=>changeTeam({planReasoning:v})}}
            onAgent={v=>changeTeam({plannerAgentId:v,planModel:'',planReasoning:undefined})}
            onModel={v=>changeTeam({planModel:v,planReasoning:undefined})}/></section>
          <section className="ir-team-section"><h3>实现与审查授权</h3><ModelGrantEditor agents={usableAgents} grants={team.modelGrants} workspaceRoot={workspaceRoot}
            replay={runtime?.runner==='mock'} onChange={v=>changeTeam({modelGrants:v})}/></section>
          <section className="ir-team-section ir-team-settings"><h3>运行设置</h3>
            <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={requireSource}
              disabled={Boolean(run.applicationGate)} onChange={e=>changeTeam({requireApplication:e.target.checked})}/>要求应用源码</label>
            <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={verifyFiles}
              disabled={Boolean(run.artifactGate)} onChange={e=>changeTeam({verifyDeliveryFiles:e.target.checked})}/>检查实现节点的交付文件</label>
            <Field label="并行上限"><Segmented options={[1,2,4,8,16,32].map(n=>({label:String(n),value:String(n)}))}
              value={String(team.concurrency)} onChange={v=>changeTeam({concurrency:Number(v)})} ariaLabel="并行上限" fill/></Field>
            <Field label="分解粒度"><Segmented options={[{label:'合并',value:'coarse'},{label:'均衡',value:'medium'},{label:'细分',value:'fine'}] as const}
              value={team.granularity} onChange={v=>changeTeam({granularity:v})} ariaLabel="分解粒度" fill/></Field>
            <Field label="审查轮次建议"><Segmented options={['1','2','3'].map(v=>({label:v+' 轮',value:v}))} value={String(team.reviewRounds)}
              onChange={v=>changeTeam({reviewRounds:Number(v) as 1|2|3})} ariaLabel="审查轮次建议" fill/></Field>
          </section>
        </fieldset>
        {!frozen&&teamError&&<p role="status" className="ir-warn">{teamError} <button type="button" onClick={()=>void reloadAgents()}>重新读取客户端</button></p>}
      </div>}
      {submitError&&<p role="alert" className="ir-warn">{submitError}</p>}
      {frozen&&!submitting&&<div className="ir-feedback" role="status" data-draft-recovery>上次草案提交尚未确认，需求、建议及执行配置已锁定。点击「核对原草案」将以相同编号查询或完成原请求，不会新开一轮。
        {frozen.selection&&<span> 原请求含 {frozen.selection.suggestionIds.length} 条建议。</span>}
      </div>}
    </div>
    <footer className="ir-foot">{step===1?<span className="ir-foot-info" title="审查不会启动下一轮执行。" aria-label="审查不会启动下一轮执行。"><Info size={15}/></span>:<span><Info size={15} aria-hidden="true"/>创建草案会调用 PM；确认任务图后开工。</span>}
      <div>{step===1?<Button variant="secondary" size="sm" type="button" disabled={submitting} title={active?'关闭窗口不会停止后台审查':'关闭'} onClick={onClose}>关闭</Button>:
        <Button variant="secondary" size="sm" type="button" disabled={submitting||!!frozen} onClick={()=>showStep(1)}>上一步</Button>}
        {step===1&&!directOnly&&receipt?.plan&&<Button size="sm" variant="secondary" type="button" data-adopt-plan disabled={!canAdoptPlan} onClick={adoptPlan}>
          <Check size={14}/>{selectedPlan?'已采纳当前版本':'采纳当前版本'}</Button>}
        {step===1?<Button type="submit" size="sm" disabled={!canAdvance} data-next-iteration-step>下一步<ArrowRight size={14}/></Button>:
          <Button type="submit" size="sm" disabled={!canCreate} data-create-iteration>{submitting?'正在创建…':frozen?'核对原草案':'创建下一轮草案'}<ArrowRight size={14}/></Button>}</div>
    </footer>
  </form>;
}
