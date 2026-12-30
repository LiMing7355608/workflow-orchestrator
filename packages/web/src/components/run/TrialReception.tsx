import { useEffect, useRef, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { operation } from '../../lib/api';
import { Button } from '../ui/Button';

export interface TrialReceptionView {
  token:string; packageFile:string; packageSha256:string; folder:string;
  model:string; reviewNodeId:string; reviewVerdict:'CHANGES_REQUESTED';reviewText:string;reviewSha256:string;
  caveats:string[];scope:'local-trial-only';formalStatus:'not-accepted';assessment:'PASS_FOR_LOCAL_TRIAL';
  status:'trial-ready'|'trial-accepted';acceptedAt?:string;mergeStatus:'awaiting-human'|'conditional-trial-only-pending'|'conditional-trial-merged';handoff?:string;mergedAt?:string;
  finalPm?:ConditionalFinalPmView;
  branch?:{id:string;sourceGraph:number;activeGraph:number;disposition:'waived-for-local-trial-only';branchSha256:string;latestReview:{attempt:number;callId:string;verdict:'changes_requested';at:string;eventSha256:string};sourceCommit:string;latestIssues?:{nodeId:string;reason:string;requiredChanges?:string[]}[];reusedNodes:{id:string;title:string;type:string;commit?:string}[]};
}
const route=(runId:string)=>'/api/runs/'+encodeURIComponent(runId)+'/trial-reception';
export function useTrialReception(runId:string,open:boolean){
  const [trial,setTrial]=useState<TrialReceptionView|null>(null);
  const [version,setVersion]=useState(0);
  useEffect(()=>{let active=true;
    void operation<{trial:TrialReceptionView|null}>(route(runId),'GET').then(r=>{if(active)setTrial(r.trial);}).catch(()=>{if(active)setTrial(null);});
    return()=>{active=false;};
  },[runId,open,version]);
  return {trial,setTrial,refresh:()=>setVersion(v=>v+1)};
}
export function TrialReceptionCard({runId,trial,onChanged,onDiscuss}:{runId:string;trial:TrialReceptionView;onChanged:(v:TrialReceptionView|null)=>void;onDiscuss:()=>void}){
  const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[copied,setCopied]=useState(false);
  const lock=useRef(false);
  useEffect(()=>{setConfirm(false);setError('');setCopied(false);},[trial.token]);
  const accepted=trial.status==='trial-accepted';
  async function receive(){
    if(lock.current||!confirm||accepted)return;
    lock.current=true;setBusy(true);setError('');
    try{const r=await operation<{trial:TrialReceptionView}>(route(runId),'POST',{token:trial.token,acknowledge:'local-trial-only'});
      if(r.trial?.token!==trial.token||r.trial.status!=='trial-accepted'||r.trial.formalStatus!=='not-accepted')throw new Error('未收到匹配的试用接收凭证');
      onChanged(r.trial);
      if(r.trial.branch&&r.trial.mergeStatus==='conditional-trial-only-pending'){
        const m=await operation<{trial:TrialReceptionView}>(route(runId)+'/merge','POST',{token:r.trial.token,acknowledge:'merge-approved-local-trial-only'});
        if(m.trial?.mergeStatus!=='conditional-trial-merged'||m.trial.token!==r.trial.token||m.trial.formalStatus!=='not-accepted')throw new Error('人工审批已登记，条件合并凭证仍待核验');onChanged(m.trial);}
    }catch(e){setError(e instanceof Error?e.message:'试用接收未确认');}finally{setBusy(false);lock.current=false;}
  }
  async function merge(){if(lock.current||!accepted||!trial.branch||trial.mergeStatus!=='conditional-trial-only-pending')return;lock.current=true;setBusy(true);setError('');
    try{const r=await operation<{trial:TrialReceptionView}>(route(runId)+'/merge','POST',{token:trial.token,acknowledge:'merge-approved-local-trial-only'});
      if(r.trial?.mergeStatus!=='conditional-trial-merged'||r.trial.token!==trial.token||r.trial.formalStatus!=='not-accepted')throw new Error('未收到匹配条件合并凭证');onChanged(r.trial);
    }catch(e){setError(e instanceof Error?e.message:'条件合并未确认');}finally{setBusy(false);lock.current=false;}}
  async function exitBranch(){if(lock.current||accepted||!trial.branch||!window.confirm('退出条件交付路径？正式图仍保持暂停，不会自动重跑。'))return;lock.current=true;setBusy(true);setError('');
    try{const r=await operation<{ok:boolean}>(route(runId)+'/exit','POST',{token:trial.token,acknowledge:'exit-conditional-without-resume'});if(!r.ok)throw new Error('退出未确认');onChanged(null);}
    catch(e){setError(e instanceof Error?e.message:'退出未确认');}finally{setBusy(false);lock.current=false;}}
  async function copy(){if(!trial.handoff)return;try{await navigator.clipboard.writeText(trial.handoff);setCopied(true);}catch{setError('复制失败，可展开交接单手动复制。');}}
  return <section className="supervisor-disclosure trial-reception" aria-label="有条件试用交付">
    <div className="flex flex-wrap items-center gap-2 px-3 py-3"><CheckCircle2 className="size-5 text-emerald-700" aria-hidden="true"/><strong>{trial.branch?'条件试用 · 审查已豁免':'本机试用审查通过'}</strong>
      <span className="supervisor-state" data-tone={accepted?'success':'warning'}>{accepted?'试用已接收':'待人工审批'}</span>
      <span className="ml-auto text-xs text-muted">正式未签收</span></div>
    <div className="px-3 pb-3 text-sm space-y-2">{trial.branch&&<div className="text-xs text-muted">冻结图 v{trial.branch.sourceGraph} · 正式图 v{trial.branch.activeGraph} 已暂停 · 第 {trial.branch.latestReview.attempt} 次正式审查要求修改</div>}<div className="break-all">{trial.packageFile} · {trial.packageSha256.slice(0,8)}</div>
      <details><summary className="cursor-pointer text-muted">原模型审查与已知限制</summary><div className="mt-2 text-xs space-y-2"><p>{trial.model} · 要求修改（原结论保留）</p><ul className="list-disc pl-5">{trial.caveats.map(c=><li key={c}>{c}</li>)}</ul><details><summary className="cursor-pointer">审查原文</summary><pre className="whitespace-pre-wrap break-words max-h-72 overflow-auto">{trial.reviewText}</pre></details></div></details>
      {!accepted?<><label className="flex items-center gap-2"><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)} disabled={busy}/>接受已知限制，仅接收本机试用版，并授权编排器条件合并</label><Button disabled={!confirm||busy} onClick={()=>void receive()}>{busy?'正在确认…':'确认条件交付审批'}</Button>{trial.branch&&<Button size="sm" variant="link" disabled={busy} onClick={()=>void exitBranch()}>退出条件交付</Button>}</>:<><div className="text-sm font-medium">{trial.mergeStatus==='conditional-trial-merged'?'条件交付已完成':trial.branch?'待编排器条件合并':'待编排器处理条件交付合并交接'}</div><details><summary className="cursor-pointer text-muted">交接单</summary><pre className="whitespace-pre-wrap break-words text-xs">{trial.handoff}</pre></details><div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={()=>void copy()}>{copied?'已复制':'复制交接单'}</Button>{trial.branch?(trial.mergeStatus==='conditional-trial-only-pending'&&<Button disabled={busy} onClick={()=>void merge()}>{busy?'正在合并…':'交由编排器条件合并'}</Button>):<Button variant="secondary" onClick={onDiscuss}>与编排器对话</Button>}</div></>}
      {error&&<p role="alert" className="text-red-600 text-xs">{error}</p>}
    </div>
  </section>;
}


export interface ConditionalFinalPmView {
  status:'available'|'requested'|'returned'|'failed'|'unavailable';profile?:{agentId:string;model:string;reasoning?:string};requestedAt?:string;finishedAt?:string;callId?:string;
  answer?:{disposition:'confirm_local_trial'|'cannot_confirm';summary:string;knownLimits:string[]};reason?:string;
}
export function ConditionalFinalPm({runId,trial,onChanged}:{runId:string;trial:TrialReceptionView;onChanged:(v:TrialReceptionView)=>void}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');const lock=useRef(false),f=trial.finalPm;
  if(trial.mergeStatus!=='conditional-trial-merged')return null;
  async function request(){if(lock.current||f?.status!=='available')return;lock.current=true;setBusy(true);setError('');
    try{const r=await operation<{trial:TrialReceptionView}>(route(runId)+'/finalize','POST',{token:trial.token,acknowledge:'final-pm-once-local-trial-only'});
      if(!r.trial?.finalPm||r.trial.token!==trial.token)throw new Error('未收到匹配的最终核对凭证');onChanged(r.trial);
    }catch(e){setError(e instanceof Error?e.message:'请重新读取状态；不会自动重试。');try{const r=await operation<{trial:TrialReceptionView|null}>(route(runId),'GET');if(r.trial?.token===trial.token)onChanged(r.trial);}catch{/* no automatic POST retry */}}finally{setBusy(false);lock.current=false;}}
  return <div className="rounded-xl border border-line px-3 py-2 mt-2 space-y-1.5 text-xs" data-final-pm>
    <strong>编排器最终核对 · 只读</strong><p className="text-muted">原宿主条件合并 {trial.mergedAt&&new Date(trial.mergedAt).toLocaleString()} · 正式验收未授予</p>
    {f?.profile&&<p>{f.profile.model} · {f.profile.agentId}{f.profile.reasoning?' · '+f.profile.reasoning:''}</p>}
    {f?.status==='available'?<Button size="sm" disabled={busy} onClick={()=>void request()}>{busy?'正在核对…':'请求当前编排器核对（单次）'}</Button>:<p className="text-muted">{f?.status==='returned'?'已收到真实编排器回执':f?.status==='requested'?'已请求，尚无终稿；不会重复调用':f?.status==='failed'?'最终核对未确认':'当前编排器暂不可用'}</p>}
    {f?.callId&&<p className="break-all">真实调用 ID：{f.callId}</p>}
    {f?.finishedAt&&<time className="text-muted" dateTime={f.finishedAt}>{new Date(f.finishedAt).toLocaleString()}</time>}
    {f?.answer&&<><p className="font-medium">{f.answer.disposition==='confirm_local_trial'?'确认本机条件交付':'不确认本机条件交付'}</p><p className="whitespace-pre-wrap">{f.answer.summary}</p><ul className="list-disc pl-4">{f.answer.knownLimits.map((x,i)=><li key={i}>{x}</li>)}</ul></>}
    {f?.reason&&<p className="text-muted">{f.reason}</p>}{error&&<p role="alert" className="text-red-600">{error}</p>}
  </div>;
}
export function ConditionalMergeNodeRecord({runId}:{runId:string}){
  const r=useTrialReception(runId,true);
  return <details className="rounded-xl border border-line bg-surface p-3 text-xs" open><summary className="cursor-pointer font-semibold">模型调用与公开输出 · 条件合并</summary>
    {r.trial?<ConditionalFinalPm runId={runId} trial={r.trial} onChanged={r.setTrial}/>:<p className="text-muted">暂未读取到条件交付回执。</p>}
    <Button variant="link" size="sm" onClick={r.refresh}>刷新回执</Button>
  </details>;
}

export function ConditionalTrialConversationCard({runId,onChanged}:{runId:string;onChanged:()=>void}){
  const r=useTrialReception(runId,true);const trial=r.trial;if(!trial)return null;
  if(trial.mergeStatus==='conditional-trial-merged')return <li className="rounded-xl border border-line px-4 py-3 text-sm"><strong className="text-success">条件交付已完成</strong><p className="text-xs text-muted">人工批准 {trial.acceptedAt&&new Date(trial.acceptedAt).toLocaleString()} · 编排器条件合并 {trial.mergedAt&&new Date(trial.mergedAt).toLocaleString()}</p><p className="text-xs text-muted">原模型要求修改；正式验收延期。</p><ConditionalFinalPm runId={runId} trial={trial} onChanged={v=>{r.setTrial(v);onChanged();}}/><details className="mt-2"><summary className="cursor-pointer text-xs text-accent">查看审查回执</summary><p className="mt-2 text-xs text-muted">第3次原生回执：CHANGES_REQUESTED；第{trial.branch?.latestReview.attempt??4}次正式回执：要求修改。</p><ul className="list-disc pl-5 text-xs">{trial.branch?.latestIssues?.map(i=><li className="mt-1" key={i.nodeId}>{i.reason}</li>)}</ul><details className="mt-2"><summary className="cursor-pointer text-xs text-muted">第3次完整公开回执</summary><pre className="whitespace-pre-wrap break-words max-h-72 overflow-auto text-xs">{trial.reviewText}</pre></details></details></li>;
  return <li><TrialReceptionCard runId={runId} trial={trial} onChanged={v=>{r.setTrial(v);onChanged();}} onDiscuss={()=>{}}/></li>;
}
