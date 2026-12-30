import { useId } from 'react';
import type { MeetingReadingVisual } from '../../../../core/src/meeting-reading-visual';
import { MarkdownText } from '../ui/MarkdownDocument';
import { readingNotices, readingLimits } from '../../lib/visual-reading';
import { WorkFacts, PlanWorkGuide, DeliveryApproach } from './PlanWorkGuide';
import { EnterprisePlan } from './EnterprisePlan';
import './customer-plan.css';

const statusLabel={planned:'这次会做',excluded:'这次不做',confirmed:'已确认',pending:'等你决定',verify:'还要核实'} as const;
type Props={visual:MeetingReadingVisual;title:string;markdown:string;round:number;unresolved?:boolean};
function SectionTitle({children}:{children:string}) {return <h3 className="brief-heading">{children}</h3>;}
function Chapter({n,children}:{n:string;children:string}){return <h2 className="brief-chapter"><span>{n}</span> {children}</h2>;}
function DecisionTable({rows,caption}:{rows:MeetingReadingVisual['decisions'];caption:string}){
  return <table className="brief-table"><caption>{caption}</caption><thead><tr><th scope="col">安排</th><th scope="col">具体内容</th></tr></thead>
    <tbody>{rows.map((d,i)=><tr key={i}><th scope="row"><span className={'brief-tag brief-'+d.status}>{statusLabel[d.status]}</span></th><td>{d.topic!==statusLabel[d.status]&&<strong className="brief-topic">{d.topic}：</strong>}{d.detail}</td></tr>)}</tbody></table>;
}
/** Read-only, version-bound customer report. Execution source and model/meeting records stay separate. */
export function CustomerPlan({visual:v,title,markdown,round,unresolved}:Props) {
  const caption=useId(),notice=readingNotices(markdown),limits=readingLimits(markdown),ordered=v.flow.kind==='sequence'&&v.flow.items.length>1;
  const expanded=!!(v.enterprise&&v.work);
  const decisions=v.decisions.filter(d=>d.status!=='pending'&&d.status!=='verify'),pending=v.decisions.length-decisions.length;
  const FlowList=ordered?'ol':'ul',hasDelivery=!!(v.work||v.milestones.length||v.deliverables?.length);
  let section=0;const next=()=>String(++section).padStart(2,'0');
  return <div className={'brief-document'+(expanded?' brief-editorial':'')} data-customer-plan>
    <header className="brief-cover">
      <div className="brief-kicker"><span className="brief-kicker-rule" aria-hidden="true"/>项目交付计划<span className="brief-dot" aria-hidden="true">·</span>客户阅读版 · 第 {round} 轮会议</div>
      <h1>{title}</h1><p className="brief-deck">{v.overview}</p>
      {v.work&&!expanded&&<WorkFacts work={v.work}/>}
      {(unresolved||pending>0)&&<p className="brief-open">{unresolved?'仅执行已满足前置条件的任务。':'其余事项见会议记录。'}{pending>0&&<span> {pending} 项条件{expanded?'见正文。':'见会议复核记录。'}</span>}</p>}
      {limits.length>0&&<div className="brief-limits"><strong>交付有限制</strong><ul>{limits.map((s,i)=><li key={i}>{s}</li>)}</ul></div>}
      {notice.length>0&&<div className="brief-notices">{notice.map((n,i)=><p key={i}>{n}</p>)}</div>}
    </header>
    {expanded?<EnterprisePlan visual={v}/>:<>{(decisions.length>0||v.flow.items.length>0)&&<><Chapter n={next()}>项目范围与使用场景</Chapter>
    {v.flow.items.length>0&&<section className="brief-section">
      <SectionTitle>{ordered?'这件事怎么做':'你可以怎么用'}</SectionTitle>
      <figure className="brief-figure"><figcaption id={caption}>{ordered?'使用流程 · 按顺序阅读':'使用场景 · 分别举例，不代表先后顺序'}</figcaption>
        <FlowList aria-labelledby={caption} className={'brief-flow '+(ordered?'brief-sequence':'brief-scenarios')}>
          {v.flow.items.map((step,i)=><li key={i}>{ordered?<span className="brief-number" aria-hidden="true">{String(i+1).padStart(2,'0')}</span>:<span className="brief-scene-dot" aria-hidden="true"/>}
            <div><strong>{step.title}</strong>{step.detail&&<p>{step.detail}</p>}</div></li>)}</FlowList>
      </figure></section>}
    {decisions.length>0&&<section className="brief-section"><SectionTitle>执行范围</SectionTitle>
      <DecisionTable rows={decisions.slice(0,8)} caption="首期功能与边界"/>
      {decisions.length>8&&<details className="brief-more"><summary>再看 {decisions.length-8} 项安排</summary><DecisionTable rows={decisions.slice(8)} caption="其余事项"/></details>}
      {Boolean(v.moreDecisions)&&<p className="brief-note">另有 {v.moreDecisions} 项未列在图表中，请查看任务与决策记录。</p>}</section>}</>}
    {hasDelivery&&<><Chapter n={next()}>里程碑与实施路径</Chapter>
    {v.milestones.length>0&&<section className="brief-section"><SectionTitle>分阶段能看到什么</SectionTitle>
      <dl className="brief-stages">{v.milestones.map((m,i)=><div key={i}><dt>{m.label}</dt><dd>{m.outcome}{m.conditional&&<span className="brief-condition">有前置条件</span>}</dd></div>)}</dl></section>}
    {v.work&&<PlanWorkGuide work={v.work}/>}
    {v.deliverables?.length?<section className="brief-section"><SectionTitle>你会拿到什么</SectionTitle><ul className="brief-outputs">{v.deliverables.map((item,i)=><li key={i}>{item}</li>)}</ul></section>:null}</>}
    {(v.examples.length>0||!!(v.work?.approach.length||v.work?.rollout.length))&&<><Chapter n={next()}>交接与验收</Chapter>
    {v.work&&<DeliveryApproach work={v.work}/>}
    {v.examples.length>0&&<section className="brief-section"><SectionTitle>{v.examples.length===1?'用一个例子看效果':'用几个例子看效果'}</SectionTitle>
      <p className="brief-note">以下是方案里的预期表现，不是成品截图或实测结果。</p>
      <div className="brief-examples">{v.examples.map((ex,i)=><section key={i} className="brief-example">
        <span className="brief-example-label">操作示例 {String(i+1).padStart(2,'0')}</span><h4>{ex.title}</h4>
        <dl><div><dt>你来做</dt><dd>{ex.action}</dd></div><div><dt>预期看到</dt><dd>{ex.result}</dd></div></dl>
        {ex.conditional&&<p className="brief-condition">有前置条件，确认后再验证。</p>}</section>)}</div></section>}</>}
    <Chapter n={next()}>依据与阅读说明</Chapter></>}
    {v.terms?.length ? <details className="brief-terms"><summary>文中用到的词：{v.terms.map(t=>t.abbr).join('、')}</summary>
      <dl>{v.terms.map(t=><div key={t.abbr}><dt>{t.abbr}</dt><dd>{t.meaning}</dd></div>)}</dl></details> : null}
    <footer className="brief-source"><strong>依据</strong>第 {round} 轮会议 · {v.origin==='chair'?'主持人汇总稿':'已交付规格整理'}。工作包、负责人和依赖以本轮规格为准，图表不是运行授权。
      <details className="brief-copy"><summary>查看完整文字阅读稿</summary><MarkdownText text={markdown}/></details>
    </footer>
  </div>;
}
