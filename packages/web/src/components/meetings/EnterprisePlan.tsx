import { useId } from 'react';
import type { MeetingReadingVisual } from '../../../../core/src/meeting-reading-visual';
import { enterpriseModules } from '../../../../core/src/enterprise-outline';
import { ModuleChapter,ModulePanels } from './EnterpriseModuleSections';
import { dependencyOrder } from '../../../../core/src/plan-work-map';
type Props={visual:MeetingReadingVisual};
const chapter=(n:number,title:string)=><h2 className="brief-chapter"><span>{String(n).padStart(2,'0')}</span> {title}</h2>;
const heading=(n:string,title:string)=><h3 className="brief-heading"><span className="brief-heading-number">{n}</span> {title}</h3>;
const sentences=(s:string)=>s.match(/[^。！？；]+[。！？；]?/gu)?.map(v=>v.trim()).filter(Boolean)??[s];
const same=(s:string)=>s.replace(/[\s。！？；,.、]/gu,'').toLowerCase();
const splitLabel=(s:string)=>{const m=/^([^：:]{2,24})[：:]\s*(.+)$/u.exec(s);return m?[m[1]!,m[2]!]:undefined;};
function ScopeList({items,numberFrom,offset=0}:{items:string[];numberFrom?:string;offset?:number}){
  return <ul className="brief-scope-list">{items.map((s,i)=>{const pair=splitLabel(s);return <li key={i}>{numberFrom?<><h4 className="brief-requirement-heading"><span>{numberFrom}.{offset+i+1}</span> {pair?.[0]??(s.length<=40?s:'功能要求 '+(offset+i+1))}</h4>{pair?<span>{pair[1]}</span>:s.length>40?<span>{s}</span>:null}</>:pair?<><strong>{pair[0]}</strong><span>{pair[1]}</span></>:s}</li>;})}</ul>;
}
function TextBlocks({items}:{items:string[]}){return <ul className="brief-business-list">{items.map((s,i)=>{const pair=splitLabel(s);return <li key={i}>{pair?<><strong>{pair[0]} · </strong>{pair[1]}</>:s}</li>;})}</ul>;}
function Detail({label,children,className='brief-detail'}:{label:string;children:React.ReactNode;className?:string}){
  return <details className={className}><summary>{label}</summary><div className="brief-detail-body">{children}</div></details>;
}
/** A short decision edition. Comprehensive implementation and acceptance are kept in expandable
 * appendices, not repeated in the body. All displayed facts remain projections of the sealed plan. */
export function EnterprisePlan({visual:v}:Props){
  const e=v.enterprise!,work=v.work!,caption=useId(),ordered=v.flow.kind==='sequence';
  const graph=dependencyOrder(work.tasks)!,lookup=new Map(work.tasks.map(t=>[t.id,t]));
  const details=new Map(e.taskDetails.map(d=>[d.id,d]));
  const tasks=graph.order.map(id=>lookup.get(id)!);
  const depth=new Map<string,number>();for(const t of tasks)depth.set(t.id,t.dependsOn.length?1+Math.max(...t.dependsOn.map(id=>depth.get(id)!)):1);
  const levels=Array.from({length:Math.max(...depth.values())},(_,i)=>tasks.filter(t=>depth.get(t.id)===i+1));
  const impact={blocking:'阻塞交付',material:'影响方案',minor:'一般事项'} as const;
  const settled=e.issues.filter(i=>i.status==='confirmed'||i.status==='planned'),pending=e.issues.filter(i=>i.status==='pending'||i.status==='verify');
  const conditional=tasks.filter(t=>t.gate!=='none').length;
  const context=sentences(e.context).filter(s=>same(s)!==same(v.overview));
  const contextLead=context[0]&&context[0].length<=100?context[0]:undefined;const contextDetails=contextLead?context.slice(1):context;
  // Exact same complete sequence already shown as a flow; don't repeat it as prose.
  const normalizedSequence=v.flow.items.map(s=>same(s.title)).join('');
  const scenarios=e.scenarios.filter(s=>ordered?same(s.replace(/(?:→|⇒|⟶|->)/gu,''))!==normalizedSequence:!v.flow.items.some(f=>same(f.title)===same(s)));
  const examples=v.examples.length?v.examples:tasks.flatMap(t=>{const check=details.get(t.id)?.acceptance[0];return check?[{title:t.title,action:check.action,result:check.expected,conditional:t.gate!=='none'}]:[];}).slice(0,3);
  const groups=enterpriseModules(e,work),userGroup=groups.find(g=>g.kind==='user'),technical=groups.filter(g=>!['user','operations','qa'].includes(g.kind)),ops=groups.find(g=>g.kind==='operations'),qa=groups.find(g=>g.kind==='qa');
  const implementation=3+technical.length,acceptance=implementation+1;
  const outcomeCount=tasks.reduce((n,t)=>n+t.outputs.length,0);
  const totalChecks=e.taskDetails.reduce((n,t)=>n+t.acceptance.length+t.omittedChecks,0);
  return <>
    <div className="brief-main-reading">
    {chapter(1,'项目概述与待决事项')}
    <section className="brief-section">
      {pending.length?<div className="brief-decision-stack">{pending.map((i,j)=><section key={j} className="brief-decision-item">
        <div><span className={'brief-tag brief-'+i.status}>{i.status==='pending'?'需要你决定':'待核实'}</span> <small>{impact[i.consequence]}</small></div>
        <strong>{i.title}</strong><p>{i.question}</p>{i.response&&i.response!=='未记录具体处理意见。'&&<p className="brief-note">{i.response}</p>}
        {!!i.taskIds.length&&<small>涉及：{i.taskIds.map(id=>lookup.get(id)?.title??id).join('、')}</small>}
      </section>)}</div>:<p className="brief-note">本轮未登记待决问题，不代表实施没有风险。</p>}
      {!!conditional&&<p className="brief-note">{conditional} 项工作受直接或上游条件影响；仍需按正式运行确认开工。</p>}
      {!!settled.length&&<Detail label={'已确认选择与方案安排（'+settled.length+' 项）'}><ul className="brief-business-list">{settled.map(i=><li key={i.id}><strong>{i.status==='confirmed'?'已确认':'方案安排'} · {i.title}：</strong>{i.response??i.question}</li>)}</ul></Detail>}
      {contextLead&&<p className="brief-note brief-context-lead">{contextLead}</p>}{contextDetails.length>0&&<Detail label="业务背景与规划依据"><div className="brief-reading-prose">{contextDetails.map((s,i)=><p key={i}>{s}</p>)}</div></Detail>}
    </section>
    {chapter(2,'用户角色与功能需求')}
    <section className="brief-section">{heading('2.1','业务功能与范围')}
      <div className="brief-scope-grid"><section><strong className="brief-scope-title">本期纳入 <small>{e.scope.length} 项</small></strong><ScopeList items={e.scope.slice(0,8)} numberFrom="2.1"/>{e.scope.length>8&&<Detail label={'其余 '+(e.scope.length-8)+' 项首期范围'}><ScopeList items={e.scope.slice(8)} numberFrom="2.1" offset={8}/></Detail>}</section>
      <section><strong className="brief-scope-title brief-scope-excluded">本期不做 <small>{e.excluded.length} 项</small></strong>{e.excluded.length?<ScopeList items={e.excluded}/>:<p className="brief-note">未单独列出排除项。</p>}</section></div>
    </section>
    <section className="brief-section">{heading('2.2','用户业务流程')}
      {v.flow.items.length>0&&<figure className="brief-figure"><figcaption id={caption}>{ordered?'主要操作流程':'独立使用场景，不代表先后顺序'}</figcaption>
        {ordered?<ol aria-labelledby={caption} className="brief-flow brief-sequence">{v.flow.items.map((s,i)=><li key={i}><span className="brief-number">{String(i+1).padStart(2,'0')}</span><div><strong>{s.title}</strong></div></li>)}</ol>:<ul className="brief-flow brief-scenarios">{v.flow.items.map((s,i)=><li key={i}><div><strong>{s.title}</strong></div></li>)}</ul>}</figure>}
      {!!scenarios.length&&<Detail label={'查看其他使用场景（'+scenarios.length+' 项）'}><div className="brief-scenario-sections">{scenarios.map((s,i)=>{const label=splitLabel(s);return <section key={i}><h4 className="brief-module-heading"><span>2.2.{i+1}</span> {label?.[0]??(s.length<=40?s:'业务场景 '+(i+1))}</h4>{label?<p>{label[1]}</p>:s.length>40?<p>{s}</p>:null}</section>;})}</div></Detail>}
    </section>
    {userGroup&&<section className="brief-project-chapter brief-user-modules">
      <h3 className="brief-heading"><span className="brief-heading-number">2.3</span> 用户角色与业务模块</h3>
      <details className="brief-detail brief-project-group"><summary>展开项目角色与相关实施要求</summary><div className="brief-detail-body"><ModulePanels group={userGroup} chapter={2} parent="2.3" reading={e} work={work}/></div></details>
    </section>}
    {technical.map((group,i)=><ModuleChapter key={group.kind} group={group} chapter={i+3} reading={e} work={work}/>)}
    {chapter(implementation,'实施计划与交付成果')}
    <section className="brief-section">{heading(implementation+'.1','里程碑与阶段成果')}
      {v.milestones.length?<ol className="brief-milestone-list">{v.milestones.map((m,i)=><li key={i}>
        <span className="brief-milestone-number">{String(i+1).padStart(2,'0')}</span><div><strong>{m.label}</strong><p>{m.outcome}</p></div><span className={m.conditional?'brief-tag brief-pending':'brief-milestone-ok'}>{m.conditional?'待满足条件':'计划内'}</span>
      </li>)}</ol>:<p className="brief-note">未单独登记阶段验收目标；下表为实际工作包。</p>}
    </section>
    <section className="brief-section">{heading(implementation+'.2','交付物与责任角色')}
      <p className="brief-note">{tasks.length} 项工作 · {outcomeCount} 项具名成果。完整任务内容见各功能章节；未登记名称的产物以原规格为准。</p>
      <table className="brief-table brief-work-table brief-summary-table"><thead><tr><th scope="col">成果 / 责任角色</th><th scope="col">工作内容</th><th scope="col">前置工作</th></tr></thead><tbody>
        {tasks.slice(0,8).map(t=><tr key={t.id}>
          <th scope="row"><strong>{t.outputs.join('、')||'产物见原规格'}</strong><span className="brief-owner">{t.owner}</span></th>
          <td><span className="brief-mobile-caption">工作内容</span><small className="brief-task-id">{t.id} · {t.stage}</small>{t.title}{t.gate!=='none'&&<span className="brief-condition">{t.gate==='direct'?'需确认':'受上游影响'}</span>}</td>
          <td><span className="brief-mobile-caption">前置工作</span>{t.dependsOn.length?<ul className="brief-inputs">{t.dependsOn.map(id=><li key={id}><small>{id}</small> {lookup.get(id)!.title}</li>)}</ul>:<span className="brief-note">无前置</span>}</td>
        </tr>)}
      </tbody></table>
      {tasks.length>8&&<p className="brief-note">其余 {tasks.length-8} 项成果、负责人及依赖见相应功能章节。</p>}
      <Detail label="查看完整依赖关系" className="brief-detail brief-full-map">
        <figure className="brief-dag"><figcaption>按直接依赖分层；同层不代表工期。</figcaption><div className="brief-dag-layers">{levels.map((layer,i)=><div key={i} className="brief-dag-layer"><strong>依赖层 {i+1}</strong><div>{layer.map(t=><section className="brief-dag-task" key={t.id}><small>{t.id}</small><strong>{t.title}</strong><span>{t.dependsOn.length?'前置 '+t.dependsOn.join(' + '):'无前置工作'}</span></section>)}</div></div>)}</div></figure>
      </Detail>
    </section>
    {chapter(acceptance,'质量验收与上线交接')}
    {examples.length>0&&<section className="brief-section">{heading(acceptance+'.1','验收操作与通过条件')}<p className="brief-note">这些是约定的预期结果，不是已通过的测试。全部 {totalChecks} 项约定见各模块明细。</p>
      <div className="brief-examples brief-examples-editorial">{examples.map((ex,i)=><section key={i} className="brief-example">
        <div><span className="brief-example-label">{String(i+1).padStart(2,'0')}</span> <strong>{ex.title}</strong>{ex.conditional&&<span className="brief-condition">有前置条件</span>}</div>
        <dl><div><dt>这样试</dt><dd>{ex.action}</dd></div><div><dt>通过标准</dt><dd>{ex.result}</dd></div></dl>
      </section>)}</div></section>}
    <section className="brief-section">{heading(acceptance+'.2','上线、交接与回退')}
      {e.rollout.length?<TextBlocks items={e.rollout}/>:<p className="brief-note">本轮未单独登记上线交接安排，需在实施前确认。</p>}
      <p className="brief-note">排期、预算及现场容量以经批准的原规格为准。本页不自行估算。</p>
    </section>
    {qa&&<section className="brief-project-chapter brief-qa-modules"><h3 className="brief-heading"><span className="brief-heading-number">{acceptance}.3</span> 质量验证任务</h3><details className="brief-detail brief-project-group"><summary>展开独立验证与验收任务</summary><div className="brief-detail-body"><ModulePanels group={qa} chapter={acceptance} parent={acceptance+'.3'} reading={e} work={work}/></div></details></section>}
    {ops&&<section className="brief-project-chapter brief-ops-modules"><h3 className="brief-heading"><span className="brief-heading-number">{acceptance}.4</span> 部署运维任务</h3><details className="brief-detail brief-project-group"><summary>展开发布、维护与交接设计</summary><div className="brief-detail-body"><ModulePanels group={ops} chapter={acceptance} parent={acceptance+'.4'} reading={e} work={work}/></div></details></section>}
    </div>
    <div className="brief-appendix">
      <p className="brief-note brief-appendix-guide">本规划共有 {tasks.length} 个实施工作包、{totalChecks} 项验收约定。点击模块目录直接阅读详细要求；下载的 HTML 保留全部可展开内容。打印未展开章节时只显示决策摘要，章节编号沿用完整规划书。</p>
      {!!e.omitted&&<p className="brief-note">阅读版已略去部分内部技术描述。完整执行条款、会议裁决及附件以原规格保存的对应版本为准。</p>}
      <p className="brief-note">如要改变范围或验收条件，请反馈给主持人形成新版本，不在历史原件上直接修改。</p>
    </div>
  </>;
}
