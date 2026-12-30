import { useCallback, useEffect, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react';
import { BookOpenText, CheckCircle2, Clock3, GitBranch, MessageSquareText, RefreshCcw, ScrollText } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { PlanReader } from './PlanReader';
import { ProjectPlanDialogue } from './ProjectPlanDialogue';
import { Button, buttonStyles } from '../ui/Button';
import { Notice } from '../ui/Workspace';
import { readComposer, readMeetingIterationPlans, reviewTime, type MeetingPlanEdition, type MeetingIterationPlans } from '../../lib/iteration-review';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';

const editionNumber=(entry:{baseline:{generation:number}})=>entry.baseline.generation+1;
const validGeneration=(n:number)=>Number.isSafeInteger(n)&&n>=2&&n<10000;
const idSafe=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const reviewSafe=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const commitSafe=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const hashSafe=/^[a-f0-9]{64}$/i;
export function projectPlanEditions(data:MeetingIterationPlans|null,meetingId:string) {
  if(!data||data.meetingId!==meetingId||!Array.isArray(data.editions))return [];
  return data.editions.filter(v=>idSafe.test(v.sourceRunId)&&v.baseline.runId===v.sourceRunId&&validGeneration(editionNumber(v))&&commitSafe.test(v.baseline.commit)&&reviewSafe.test(v.baseline.deliveryRevision)&&
      reviewSafe.test(v.reviewId)&&Number.isSafeInteger(v.plan.revision)&&v.plan.revision>0&&hashSafe.test(v.plan.sha256))
    .slice().sort((a,b)=>b.plan.updatedAt.localeCompare(a.plan.updatedAt)||b.plan.revision-a.plan.revision||a.reviewId.localeCompare(b.reviewId));
}
export function planAdoptionState(edition:MeetingPlanEdition) {
  return (edition.adoptions||[]).filter(a=>a.planRevision===edition.plan.revision&&a.planSha256===edition.plan.sha256&&idSafe.test(a.runId));
}
function iteratorLink(runId:string,reviewId?:string) {
  const p=new URLSearchParams({iterate:'1'});
  if(reviewId&&reviewSafe.test(reviewId))p.set('iterationReview',reviewId);
  return '/runs/'+encodeURIComponent(runId)+'?'+p;
}
type Source=NonNullable<MeetingIterationPlans['sources']>[number];
const actionClass=buttonStyles({size:'sm',variant:'primary'});
const quietLink=buttonStyles({size:'sm',variant:'secondary'});

/** One reader and one project document record. Version tabs only choose persisted
 * editions of this exact meeting lineage; browsing never dispatches a model. */
export function ProjectPlanEditions({meetingId,v1}:{meetingId:string;v1:ComponentProps<typeof PlanReader>}) {
  const [params,setParams]=useSearchParams();
  const raw=params.get('planVersion'), parsed=raw===null?1:Number(raw);
  const invalid=params.getAll('planVersion').length>1||params.getAll('planReview').length>1||params.getAll('planChat').length>1||
    (params.has('planChat')&&!['0','1'].includes(params.get('planChat')!))||
    (raw!==null&&(!/^\d{1,4}$/.test(raw)||parsed<1))||(params.has('planReview')&&(parsed===1||!reviewSafe.test(params.get('planReview')||'')));
  const version=invalid?1:parsed;
  const requestedReview=params.get('planReview');
  const {data,loading,stale,reload,refresh}=useLiveSnapshot(()=>readMeetingIterationPlans(meetingId).catch(()=>null),{retainOnError:true});
  const editions=projectPlanEditions(data,meetingId);
  const sources=(data?.meetingId===meetingId&&data?.sources||[]).filter(s=>idSafe.test(s.sourceRunId)&&s.baseline.runId===s.sourceRunId&&validGeneration(editionNumber(s))&&commitSafe.test(s.baseline.commit)&&reviewSafe.test(s.baseline.deliveryRevision));
  const versions=[1,2,...new Set([...editions.map(editionNumber),...sources.map(editionNumber)].filter(n=>n>2))].sort((a,b)=>a-b);
  const group=editions.filter(e=>editionNumber(e)===version), baselineSources=sources.filter(e=>editionNumber(e)===version);
  const edition=requestedReview?group.find(e=>e.reviewId===requestedReview):group[0];
  const [sourceSelection,setSourceSelection]=useState('');
  const [,draftChanged]=useState(0);
  const updateDraft=useCallback(()=>draftChanged(n=>n+1),[]);
  const source=baselineSources.find(s=>s.sourceRunId===sourceSelection)||baselineSources[0];
  const chatOpen=!invalid&&version>1&&params.get('planChat')!=='0';
  // A live conversation is bound to the exact review selected when it opened.
  // A newer, unrelated receipt must never silently replace its chat.
  useEffect(()=>{
    if(!chatOpen||requestedReview||!edition)return;
    setParams(old=>{if(old.get('planVersion')!==String(version)||old.has('planReview'))return old;
      const next=new URLSearchParams(old);next.set('planReview',edition.reviewId);return next;},{replace:true});
  },[chatOpen,requestedReview,edition?.reviewId,version,setParams]);
  function toggleChat(){
    if(!edition)return;
    setParams(old=>{const p=new URLSearchParams(old);p.set('planReview',edition.reviewId);p.set('planChat',chatOpen?'0':'1');return p;});
  }
  const tabrefs=useRef<Map<number,HTMLButtonElement>>(new Map());
  const panelId='project-edition-panel-'+meetingId;
  useEffect(()=>{
    if(version===1)return;
    void refresh();
    const poll=window.setInterval(()=>{if(!document.hidden)void refresh();},4500);
    const focus=()=>{if(!document.hidden)void refresh();};window.addEventListener('focus',focus);
    return()=>{clearInterval(poll);window.removeEventListener('focus',focus);};
  },[version,refresh]);
  function choose(next:number,review?:string){
    setParams(old=>{const p=new URLSearchParams(old);if(next===1)p.delete('planVersion');else p.set('planVersion',String(next));
      if(review&&reviewSafe.test(review))p.set('planReview',review);else p.delete('planReview');return p;});
    setSourceSelection('');
  }
  function key(e:KeyboardEvent<HTMLButtonElement>,n:number){
    let idx=versions.indexOf(n);
    if(e.key==='ArrowLeft')idx=(idx+versions.length-1)%versions.length;
    else if(e.key==='ArrowRight')idx=(idx+1)%versions.length;
    else if(e.key==='Home')idx=0;else if(e.key==='End')idx=versions.length-1;else return;
    e.preventDefault();const next=versions[idx]!;choose(next);requestAnimationFrame(()=>tabrefs.current.get(next)?.focus());
  }
  const local=edition&&readComposer(edition.sourceRunId,edition.baseline.commit,edition.baseline.deliveryRevision).acceptedPlan;
  const picked=!!edition&&local?.reviewId===edition.reviewId&&local.planRevision===edition.plan.revision&&local.planSha256===edition.plan.sha256;
  const adoptions=edition?planAdoptionState(edition):[];
  const imported=adoptions[0];
  const ready=!!edition&&edition.plan.artifactReady===true&&typeof edition.markdown==='string'&&!!edition.markdown.trim();
  let state=imported?'已导入运行':picked?'已采纳 · 待导入':'草案 · 待采纳';
  if(edition?.dialogueStatus==='running')state='正在修订';
  else if(edition?.pendingQueueCount)state=edition.queuePaused?'后续要求已暂停':'后续要求待处理';
  else if(!ready)state='等待落盘核验';
  if(stale)state='离线副本 · 待重新核对';
  return <div className="docs-focused-report project-version-reader">
    <div className="project-edition-bar">
      <div className="project-edition-label"><GitBranch size={15}/><span>计划版本</span></div>
      <nav className="project-edition-tabs" aria-label="同一项目计划版本" role="tablist">
        {versions.map(n=><button type="button" key={n} ref={el=>{if(el)tabrefs.current.set(n,el);else tabrefs.current.delete(n);}}
          role="tab" aria-selected={version===n} tabIndex={version===n?0:-1} aria-controls={panelId}
          onKeyDown={e=>key(e,n)} onClick={()=>choose(n)} data-project-plan-version={n}>
          {n===1?<BookOpenText size={14}/>:<ScrollText size={14}/>}
          <b>V{n}</b><span>{n===1?'原始计划':'迭代方案'}</span>
          {n>1&&editions.some(d=>editionNumber(d)===n)&&<i/>}
        </button>)}
      </nav>
      {version>1&&ready&&<Button type="button" size="sm" variant={chatOpen?'secondary':'ghost'} data-toggle-plan-chat aria-pressed={chatOpen} onClick={toggleChat}><MessageSquareText size={15}/>{chatOpen?'收起审查对话':'与审查 Agent 交流'}</Button>}
      {version>1&&<Button type="button" size="sm" variant="ghost" aria-label="重新读取当前方案版本" onClick={()=>void reload()}><RefreshCcw size={13}/>刷新</Button>}
      {version===1&&<span className="project-edition-static"><CheckCircle2 size={13}/>原交付保留</span>}
    </div>
    <div className="project-edition-panel" id={panelId} role="tabpanel" aria-label={invalid?'版本不明确':'V'+version+' 项目计划'}>
      {invalid?<Notice tone="warning">计划版本链接不明确。<Button onClick={()=>choose(1)} size="sm" variant="ghost">返回 V1</Button></Notice>:
      version===1?<PlanReader key="v1" {...v1} positionKey={v1.readingKey}/>:loading?<Notice tone="loading">正在核对本项目的迭代方案…</Notice>:
      (!data||data.meetingId!==meetingId)?<Notice tone="warning">无法读取本项目的迭代方案，未展示其他记录。<Button onClick={()=>void reload()} size="sm" variant="ghost">重试</Button></Notice>:
      !edition?<section className="project-edition-empty">
        <span className="project-empty-icon"><ScrollText size={24}/></span>
        <h2>{requestedReview?'未找到这份迭代方案':`尚未生成 V${version} 整改计划`}</h2>
        <p>完成审查后，新版会出现在这里。</p>
        {requestedReview?<Button variant="secondary" onClick={()=>choose(version)}>查看本版最新方案</Button>:
          source?<><SourceChooser sources={baselineSources} current={source} onChange={s=>setSourceSelection(s)}/>
            <Link className={actionClass} to={iteratorLink(source.sourceRunId)}><GitBranch size={15}/>开始下一轮整改计划</Link>
</>:
          <small>上一轮尚无可核对的签收基线。签收后即可从这里进入迭代。</small>}
      </section>:!ready?<section className="project-edition-empty"><Notice tone="warning">该方案已有审查记录，但尚未通过当前落盘校验，暂不读取正文。</Notice>
        <Link className={quietLink} to={iteratorLink(edition.sourceRunId,edition.reviewId)}>查看原审查会话</Link></section>:
      <div className="project-plan-workspace" data-chat-open={chatOpen||undefined}>
      <PlanReader key={edition.reviewId+':'+edition.plan.sha256} text={edition.markdown!} title={edition.plan.title} filename={`project-plan-v${version}.md`}
        readingKey={JSON.stringify([meetingId,version,edition.reviewId,edition.plan.sha256])}
        positionKey={JSON.stringify([meetingId,version,edition.reviewId,edition.plan.sha256])}
        backLink={{to:'/documents',label:'返回计划书列表'}}
        relatedLink={{to:iteratorLink(edition.sourceRunId,edition.reviewId),label:'返回迭代审查设置'}}
        runAction={imported?{to:'/runs/'+encodeURIComponent(imported.runId),label:'查看已导入运行',hint:'此运行已采用当前精确计划，不代表当前迭代已交付。'}:
          undefined}
        editionBar={<div className="project-edition-meta">
          {group.length>1&&<label className="project-edition-select">审查来源<select aria-label="本版本审查来源" value={edition.reviewId} onChange={e=>choose(version,e.target.value)}>
            {group.map(e=><option value={e.reviewId} key={e.reviewId}>{e.plan.title} · {reviewTime(e.plan.updatedAt)} · {e.baseline.commit.slice(0,8)}</option>)}</select></label>}
          <span className={'project-plan-state'+(imported?' project-imported':'')}><Clock3 size={13}/>{state}</span>
          <span>修订 {edition.plan.revision}</span><code title={edition.plan.sha256}>SHA {edition.plan.sha256.slice(0,8)}</code>
          <span title={edition.baseline.commit}>上一版 {edition.baseline.commit.slice(0,8)}</span>
          {edition.mode==='mock'&&<span>演练记录</span>}
          <details><summary>来源与落盘</summary><p>{edition.plan.source?.title||'签收来源'}{edition.plan.source?.sha256&&' · '+edition.plan.source.sha256.slice(0,8)}</p>
            <p>{edition.plan.source?.reference}{edition.plan.artifactPath&&' · 已落盘：'+edition.plan.artifactPath}</p>
            <p>来源运行：{edition.sourceRunId}。采纳和导入均以本版哈希为准，未覆盖原计划书。</p>
            {imported&&<p>当前导入运行：{imported.runStatus==='completed'?'已完成':'未完成'}。</p>}
          </details>
          {data.truncated&&<span>仅显示可核对的近期版本</span>}
        </div>}/>
      {chatOpen&&<ProjectPlanDialogue key={JSON.stringify([edition.sourceRunId,edition.baseline.commit,edition.baseline.deliveryRevision,edition.reviewId])}
        meetingId={meetingId} edition={edition} staleEdition={stale||!ready} onPlanUpdate={refresh} onDraftUpdate={updateDraft}/>}
      </div>}
    </div>
  </div>;
}
function SourceChooser({sources,current,onChange}:{sources:Source[];current:Source;onChange:(id:string)=>void}){
  return <div className="project-source-chooser">{sources.length>1?<label>选择签收来源<select value={current.sourceRunId} onChange={e=>onChange(e.target.value)}>
    {sources.map(s=><option value={s.sourceRunId} key={s.sourceRunId}>{s.title||'签收运行'} · {s.baseline.commit.slice(0,8)}</option>)}</select></label>:<span>{current.title||'已签收运行'} · <code>{current.baseline.commit.slice(0,8)}</code></span>}</div>;
}
