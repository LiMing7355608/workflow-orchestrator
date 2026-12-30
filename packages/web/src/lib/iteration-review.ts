import { operation } from './api';
import type { ModelGrants } from '../types/agent';

export interface ReviewRoute {
  id: string; agentId: string; label: string; model: string; reasoningEffort?: string; transport?: string; warning?:string;
}
export interface ReviewBase { runId: string; commit: string; deliveryRevision: string; generation: number }
export interface IterationSuggestion {
  id: string; title: string; priority: 'P0' | 'P1' | 'P2'; category: string; problem: string;
  evidence: { path: string; line?: number; quote?: string; verified: boolean }[];
  acceptance: string; rationale: string;
}
export interface IterationPlan {
  revision:number;sha256:string;title:string;summary:string;sections:{id:string;title:string;body:string}[];
  updatedAt:string;source?:{kind?:string;title?:string;sha256?:string;reference?:string;verified?:boolean;[key:string]:unknown};artifactPath?:string;artifactReady?:boolean;
}
export interface ReviewDialogueTurn {id:string;role:'user'|'assistant';text:string;at:string;requestId?:string}
export interface ReviewDialogue {sessionId:string;mode?:'app-managed';turns:ReviewDialogueTurn[];status:'ready'|'running'|'failed'|'interrupted';error?:string;requests?:{requestId:string;status:'running'|'completed'|'failed'|'interrupted';baseRevision:number;baseSha256:string;error?:string}[]}
export interface ReviewFeedbackAttempt {reviewId:string;requestId:string;expectedPlanRevision:number;expectedPlanSha256:string;message:string}
export interface PlanPick {reviewId:string;planRevision:number;planSha256:string;title?:string;summary?:string}
export type ReviewQueueStatus='queued'|'running'|'completed'|'failed'|'interrupted'|'cancelled';
export interface ReviewQueueItem {requestId:string;message:string;status:ReviewQueueStatus;createdAt:string;updatedAt:string;error?:string;planRevision?:number}
export interface ReviewRestartItem {requestId:string;status:'running'|'completed'|'failed'|'interrupted'|'cancelled';createdAt?:string;updatedAt?:string;error?:string}
export type ReviewMonitorKind='accepted'|'checking'|'dispatched'|'client_started'|'client_activity'|'list'|'search'|'read'|'public_output'|'public_note'|'returned'|'validating'|'completed'|'failed'|'cancelled'|'interrupted';
export interface ReviewMonitorEvent {kind:ReviewMonitorKind;at:string;count?:number;chars?:number;note?:string}
export interface IterationReceipt {
  monitor?:{requestId:string;events:ReviewMonitorEvent[]}[];
  id: string; requestId?: string; status: 'running'|'completed'|'failed'|'interrupted'|'cancelled'; createdAt: string; updatedAt: string;
  baseline: ReviewBase; reviewer: ReviewRoute;
  mode?: 'real'|'mock'; reportedModel?: string;
  scope?: { filesRead: number; bytesRead: number; filesAvailable: number };
  suggestions: IterationSuggestion[]; error?: string; dialogue?:ReviewDialogue; plan?:IterationPlan;
  focus?:string;feedbackQueue?:ReviewQueueItem[];queuePaused?:boolean;stopRequestedAt?:string;
  restartRequests?:ReviewRestartItem[];activeRequestId?:string;
  incomplete?:{reason?:string;missingSections?:string[];partial?:{assistantMessage?:string}};

}
export interface IterationReviewView {
  eligible: boolean; reason?: string; baseline?: ReviewBase;
  reviewers: ReviewRoute[];
  reviewAgents?: {agentId:string;label:string;transport?:string;reason?:string}[];
  workspaceRoot?:string;
  previousTeam?:Partial<IterationTeam>;
 defaultReviewerId?: string;
  unavailableReviewers?: { agentId: string; model?: string; reason: string }[];
  review?: IterationReceipt; reviews?: IterationReceipt[];
}
export interface MeetingPlanEdition {
  sourceRunId:string;baseline:ReviewBase;reviewId:string;mode:'real'|'mock';plan:IterationPlan;
  markdown?:string;dialogueStatus?:ReviewDialogue['status'];pendingQueueCount?:number;queuePaused?:boolean;versions?:{revision:number;sha256:string;at:string;requestId:string}[];
  adoptions?:{runId:string;generation:number;planRevision:number;planSha256:string;runStatus:string}[];
}
export interface MeetingIterationPlans {
  meetingId:string;
  editions:MeetingPlanEdition[];
  sources?:{sourceRunId:string;baseline:ReviewBase;title?:string}[];truncated?:boolean;
}
export const readMeetingIterationPlans=(meetingId:string)=>operation<MeetingIterationPlans>('/api/meetings/'+encodeURIComponent(meetingId)+'/iteration-plans','GET');
export interface IterationPick {reviewId: string; suggestionIds: string[]; planRevision?:number;planSha256?:string}
export interface IterationTeam {
  requireApplication?:boolean;verifyDeliveryFiles?:boolean;
  plannerAgentId:string;planModel:string;planReasoning?:string;modelGrants:ModelGrants;
  concurrency:number;granularity:'coarse'|'medium'|'fine';reviewRounds:1|2|3;
}
export function iterationTeam(input?:Partial<IterationTeam>):IterationTeam {
  return {...(typeof input?.requireApplication==='boolean'&&{requireApplication:input.requireApplication}),
    ...(typeof input?.verifyDeliveryFiles==='boolean'&&{verifyDeliveryFiles:input.verifyDeliveryFiles}),plannerAgentId:input?.plannerAgentId||'',planModel:input?.planModel||'',planReasoning:input?.planReasoning,
    modelGrants:input?.modelGrants?JSON.parse(JSON.stringify(input.modelGrants)):{implement:[],review:[]},
    concurrency:[1,2,4,8,16,32].includes(input?.concurrency||0)?input!.concurrency!:2,
    granularity:input?.granularity||'medium',reviewRounds:input?.reviewRounds||2};
}
export interface ReviewSelection {agentId:string;model:string;reasoningEffort?:string}
export type ReviewAttempt={requestId:string;focus?:string}&(ReviewSelection|{reviewerId:string});
export interface IterationDraftIntent {
  requestId: string;
  goal: string;
  selection?: IterationPick;
  configuration?: IterationTeam;
}
/** Freeze the entire server-bound intent before any dispatch, even if a late review arrives. */
export const freezeDraftIntent = (requestId: string, text:string, selection?:IterationPick, configuration?:IterationTeam):IterationDraftIntent =>
  ({requestId,goal:iterationGoal(text,selection?.suggestionIds.length||0,!!selection?.planSha256),...(selection ? {
    selection:{reviewId:selection.reviewId,suggestionIds:[...selection.suggestionIds],...(selection.planRevision!==undefined?{planRevision:selection.planRevision,planSha256:selection.planSha256}:{})}} : {}),...(configuration ? {configuration:JSON.parse(JSON.stringify(configuration))}: {})});
function readIntent(value:unknown):IterationDraftIntent|undefined {
  if(!value||typeof value!=='object')return;
  const x=value as Partial<IterationDraftIntent>;
  if(typeof x.requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(x.requestId)||typeof x.goal!=='string'||!x.goal.trim())return;
  const s=x.selection;
  if(s!==undefined&&(!s||typeof s.reviewId!=='string'||!Array.isArray(s.suggestionIds)||(!s.suggestionIds.length&&!s.planSha256)||
    s.suggestionIds.length>8||!s.suggestionIds.every(v=>typeof v==='string')))return;
  return freezeDraftIntent(x.requestId,x.goal,s,x.configuration);
}
const endpoint = (runId: string) => '/api/runs/' + encodeURIComponent(runId) + '/iteration-review';
export const readIterationReview = (runId: string) => operation<IterationReviewView>(endpoint(runId), 'GET');
export const generateIterationReview = (runId: string, input: ReviewAttempt & {expectedCommit:string; deliveryRevision:string}) =>
  operation<IterationReviewView>(endpoint(runId), 'POST', {...input, authorized: true});
export const sendIterationFeedback=(runId:string,input:ReviewFeedbackAttempt) =>
  operation<IterationReviewView>(endpoint(runId)+'/dialogue','POST',{...input,authorized:true});
export function hasPendingReviewWork(receipt:IterationReceipt|undefined) {
  return !!receipt&&(receipt.status==='running'||receipt.dialogue?.status==='running'||
    !!receipt.feedbackQueue?.some(q=>q.status==='queued'||q.status==='running'));
}
export function unappliedQueueRequirements(receipt:IterationReceipt|undefined) {
  const items=receipt?.feedbackQueue||[];
  return items.filter((q,i)=>['failed','interrupted'].includes(q.status)&&!items.slice(i+1).some(later=>later.message===q.message&&later.status==='completed'));
}
export function activeReviewCall(receipt:IterationReceipt|undefined) {
  return receipt?.activeRequestId;
}
export type ReviewControlIntent={
  kind:'queue'|'retry'|'cancel'|'pause'|'resume'|'stop'|'restart'|'remove';
  requestId?:string; failedRequestId?:string; message?:string; expectedActiveRequestId?:string;
}
export type ReviewOperationDraft={text:string;pending?:ReviewControlIntent};
const operationKey=(receipt:IterationReceipt)=>'orchestrator.iteration-review-control.v1:'+JSON.stringify([receipt.baseline.runId,receipt.baseline.commit,receipt.baseline.deliveryRevision,receipt.id]);
export function readReviewOperation(receipt:IterationReceipt):ReviewOperationDraft {
  try{
    const v=JSON.parse(localStorage.getItem(operationKey(receipt))||'null');
    return {text:typeof v?.text==='string'?v.text.slice(0,2000):'',pending:v?.pending&&['queue','retry','cancel','pause','resume','stop','restart','remove'].includes(v.pending.kind)?v.pending:undefined};
  }catch{return {text:''};}
}
export function storeReviewOperation(receipt:IterationReceipt, draft:ReviewOperationDraft):boolean {
  try{localStorage.setItem(operationKey(receipt),JSON.stringify(draft));return true;}catch{return false;}
}
export function reviewControlAcknowledged(receipt:IterationReceipt|undefined,intent:ReviewControlIntent):boolean {
  switch(intent.kind){
    case 'remove':return !receipt;
    case 'queue':case 'retry':return !!receipt?.feedbackQueue?.some(q=>q.requestId===intent.requestId);
    case 'cancel':return !!receipt?.feedbackQueue?.some(q=>q.requestId===intent.requestId&&q.status==='cancelled');
    case 'pause':return receipt?.queuePaused===true;
    case 'resume':return !!receipt&&receipt.queuePaused!==true;
    case 'stop':return !!receipt&&((!receipt.activeRequestId||receipt.activeRequestId===intent.expectedActiveRequestId)&&!!receipt.stopRequestedAt||receipt.status==='cancelled'||receipt.dialogue?.status==='interrupted');
    case 'restart':return !!receipt&&!!receipt.restartRequests?.some(a=>a.requestId===intent.requestId);
    default:return false;
  }
}
export function sendReviewControl(receipt:IterationReceipt,intent:ReviewControlIntent) {
  const {kind,...detail}=intent,base=receipt.baseline;
  const prefix=kind==='queue'?'/feedback-queue':kind==='retry'?'/feedback-queue/retry':kind==='cancel'?'/feedback-queue/cancel':'/'+kind;
  return operation<IterationReviewView>(endpoint(base.runId)+prefix,'POST',{
    reviewId:receipt.id,expectedCommit:base.commit,deliveryRevision:base.deliveryRevision,...detail,...(kind==='cancel'?{}:{authorized:true})
  });
}
export function planSelection(receipt:IterationReceipt|undefined,pick:PlanPick|undefined,ids:string[]):IterationPick|undefined {
  if(!receipt||!receipt.plan||receipt.plan.artifactReady===false||receipt.status!=='completed'||hasPendingReviewWork(receipt)||!pick||
    pick.reviewId!==receipt.id||pick.planRevision!==receipt.plan.revision||pick.planSha256!==receipt.plan.sha256)return;
  return {reviewId:receipt.id,suggestionIds:checkedSuggestions(receipt,ids),planRevision:pick.planRevision,planSha256:pick.planSha256};
}
export const sameBase = (base: ReviewBase|undefined, runId: string, commit?: string, revision?: string) =>
  !!base && !!commit && !!revision && base.runId === runId && base.commit === commit && base.deliveryRevision === revision;
export function visibleReceipts(view: IterationReviewView | undefined, runId: string, commit?: string, revision?: string): IterationReceipt[] {
  const result: IterationReceipt[] = [], seen = new Set<string>();
  for (const receipt of [view?.review, ...(view?.reviews ?? [])]) {
    if (!receipt || seen.has(receipt.id) || !sameBase(receipt.baseline, runId, commit, revision)) continue;
    seen.add(receipt.id); result.push(receipt);
  }
  return result;
}
// Keep selection identity, never trust persisted suggestions as an authoritative receipt.
export function checkedSuggestions(receipt: IterationReceipt | undefined, wanted: readonly string[]) {
  if (receipt?.status !== 'completed') return [];
  return [...new Set(receipt.suggestions.filter(s => wanted.includes(s.id)).map(s => s.id))];
}
export function iterationGoal(text: string, selectedCount: number, hasPlan=false) {
  return text.trim() || (hasPlan?'按已采纳的迭代方案规划下一版': selectedCount > 0 ? '按独立审查建议优化下一版' : '');
}
export const effortText = (value?: string) => value ? ({off:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最高'}[value] || value) : '默认';
export const reviewTime = (value: string) => {const date=new Date(value);return Number.isFinite(+date)? date.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}) : '时间未记录';};

export type ComposerDraft = {
  text: string; reviewerId: string; receiptId: string; picks: Record<string,string[]>;
  pending?: ReviewAttempt;
  reviewFocus?:string;
  directOnly?:boolean;
  reviewSelection?:ReviewSelection;
  acceptedPlan?:PlanPick;
  skipPlan?:boolean;
  /** v1 workspace drafts migrate to per-review fields; never share free text across sessions. */
  feedbackText?:string;
  feedbackTexts?:Record<string,string>;
  feedbackPending?:ReviewFeedbackAttempt;
  team?:IterationTeam;
  step?:1|2;
  creating?: IterationDraftIntent;
};
const emptyDraft = (): ComposerDraft => ({text:'', reviewerId:'', receiptId:'', picks:{}});
const keyOf = (id:string, commit?:string, revision?:string) => 'orchestrator.iteration-composer.v1:'+JSON.stringify([id,commit||null,revision||null]);
export function readComposer(id:string, commit?:string, revision?:string): ComposerDraft {
  try {
    const data=JSON.parse(localStorage.getItem(keyOf(id,commit,revision)) || 'null'); if(!data || typeof data!=='object') return emptyDraft();
    const picks:Record<string,string[]> = Object.create(null);
    for(const [key,list] of Object.entries(data.picks || {}).slice(-24)) if(Array.isArray(list)) picks[key]=[...new Set(list.filter((v):v is string=>typeof v==='string'))].slice(0,64);
    const feedbackTexts:Record<string,string>=Object.create(null);
    for(const [key,text] of Object.entries(data.feedbackTexts||{}).slice(-32))
      if(/^[a-f0-9-]{36}$/i.test(key)&&typeof text==='string')feedbackTexts[key]=text.slice(0,2000);
    return {...(data.directOnly===true?{directOnly:true}:{}),...(typeof data.reviewFocus==='string'?{reviewFocus:data.reviewFocus.slice(0,2000)}:{}),text:typeof data.text==='string'?data.text:'',reviewerId:typeof data.reviewerId==='string'?data.reviewerId:'',
      receiptId:typeof data.receiptId==='string'?data.receiptId:'',picks,
      pending:data.pending && typeof data.pending.requestId==='string' && (typeof data.pending.reviewerId==='string'||(typeof data.pending.agentId==='string'&&typeof data.pending.model==='string'))?data.pending:undefined,
      reviewSelection:data.reviewSelection,acceptedPlan:data.acceptedPlan,skipPlan:data.skipPlan===true?true:undefined,feedbackText:typeof data.feedbackText==='string'?data.feedbackText:undefined,...(Object.keys(feedbackTexts).length?{feedbackTexts}:{}),feedbackPending:data.feedbackPending,team:data.team,step:data.creating||data.step===2?2:data.step===1?1:undefined,creating:readIntent(data.creating)};
  }catch{return emptyDraft();}
}
export function storeComposer(id:string, commit:string|undefined, revision:string|undefined, data:ComposerDraft|null):boolean {
  try { const key=keyOf(id,commit,revision); if(data) localStorage.setItem(key,JSON.stringify(data)); else localStorage.removeItem(key); return true; }catch{return false;}
}


/** Keep an unsent message and a transport-uncertain request in their exact
 * review conversation. The wizard and the project reader share this state. */
export function reviewFeedbackText(draft:ComposerDraft,reviewId:string):string {
  if(draft.feedbackPending?.reviewId===reviewId)return draft.feedbackPending.message;
  const own=draft.feedbackTexts?.[reviewId];
  if(typeof own==='string')return own;
  return draft.receiptId===reviewId&&!draft.feedbackPending?draft.feedbackText||'':'';
}
export function withReviewFeedbackText(draft:ComposerDraft,reviewId:string,text:string):ComposerDraft {
  const texts:Record<string,string>={...draft.feedbackTexts};
  if(draft.receiptId&&draft.receiptId!==reviewId&&draft.feedbackText!==undefined&&texts[draft.receiptId]===undefined)
    texts[draft.receiptId]=draft.feedbackText;
  texts[reviewId]=text.slice(0,2000);
  return {...draft,feedbackText:undefined,feedbackTexts:texts};
}
export function confirmReviewFeedback(draft:ComposerDraft,receipt:IterationReceipt|undefined):ComposerDraft {
  const attempt=draft.feedbackPending;
  if(!attempt||receipt?.id!==attempt.reviewId)return draft;
  const acknowledged=receipt.dialogue?.requests?.find(r=>r.requestId===attempt.requestId);
  if(!acknowledged)return draft;
  return withReviewFeedbackText({...draft,feedbackPending:undefined},attempt.reviewId,
    acknowledged.status==='failed'||acknowledged.status==='interrupted'?attempt.message:'');
}
export function projectEditionLink(meetingId:string,edition:Pick<MeetingPlanEdition,'reviewId'|'baseline'>) {
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(meetingId)||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(edition.reviewId)||
    !Number.isSafeInteger(edition.baseline.generation)||edition.baseline.generation<1||edition.baseline.generation>=9999)return;
  return '/documents?'+new URLSearchParams({meeting:meetingId,planVersion:String(edition.baseline.generation+1),
    planReview:edition.reviewId,planChat:'1'});
}
export async function locateIterationPlan(meetingIds:string[],receipt:IterationReceipt):Promise<string|undefined> {
  if(!receipt.plan||receipt.plan.artifactReady!==true||receipt.status!=='completed')return;
  for(const meetingId of [...new Set(meetingIds)].slice(0,16)){
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(meetingId))continue;
    try{
      const result=await readMeetingIterationPlans(meetingId);
      if(result.meetingId!==meetingId)continue;
      const entry=result.editions.find(e=>e.reviewId===receipt.id&&e.sourceRunId===receipt.baseline.runId&&
        sameBase(e.baseline,receipt.baseline.runId,receipt.baseline.commit,receipt.baseline.deliveryRevision)&&
        e.baseline.generation===receipt.baseline.generation&&e.plan.revision===receipt.plan!.revision&&
        e.plan.sha256===receipt.plan!.sha256&&e.plan.artifactReady===true&&typeof e.markdown==='string'&&!!e.markdown.trim());
      if(entry)return projectEditionLink(meetingId,entry);
    }catch{/* No unverified title or alternative project may be substituted. */}
  }
}
