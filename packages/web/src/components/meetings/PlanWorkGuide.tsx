import { dependencyOrder, type PlanWorkMap, type WorkPackage } from '../../../../core/src/plan-work-map';

export function WorkFacts({work}:{work:PlanWorkMap}){
  const roles=new Set(work.tasks.map(t=>t.owner)),edges=work.tasks.reduce((n,t)=>n+t.dependsOn.length,0);
  return <dl className="brief-facts" aria-label="本轮计划概况">{[[work.tasks.length,'项工作包'],[roles.size,'个负责角色'],[edges,'条直接依赖']].map(([n,label])=>
    <div key={label}><dt>{label}</dt><dd>{n}</dd></div>)}</dl>;
}
export function PlanWorkGuide({work,numbered=false}:{work:PlanWorkMap;numbered?:boolean}){
  const graph=dependencyOrder(work.tasks);if(!graph)return null;
  const tasks=new Map(work.tasks.map(t=>[t.id,t]));
  const sorted=graph.order.map(id=>tasks.get(id)!);
  const joins=sorted.filter(t=>t.dependsOn.length>1);
  const depths=new Map<string,number>();for(const t of sorted)depths.set(t.id,t.dependsOn.length?1+Math.max(...t.dependsOn.map(id=>depths.get(id)!)):1);
  const levels=Array.from({length:Math.max(...depths.values())},(_,i)=>sorted.filter(t=>depths.get(t.id)===i+1));
  const table=(rows:WorkPackage[],label:string)=><table className="brief-table brief-work-table"><caption>{label}</caption>
    <thead><tr><th scope="col">工作包与负责人</th><th scope="col">必须先完成</th><th scope="col">交付与验收</th></tr></thead>
    <tbody>{rows.map(t=><tr key={t.id}>
      <th scope="row"><small className="brief-task-id">{t.id} · {t.stage}</small><strong>{t.title}</strong><span className="brief-owner">{t.owner}</span></th>
      <td><span className="brief-mobile-caption" aria-hidden="true">必须先完成</span>{t.dependsOn.length?<ul className="brief-inputs">{t.dependsOn.map(id=><li key={id}>{tasks.get(id)!.title}<small>{id}</small></li>)}</ul>:<span className="brief-note">无上游任务</span>}
        {t.gate!=='none'&&<span className="brief-condition">{t.gate==='direct'?'本项有前置条件':'受上游条件影响'}</span>}</td>
      <td><span className="brief-mobile-caption" aria-hidden="true">交付与验收</span>{t.outputs.length?<p className="brief-delivery">{t.outputs.join('、')}</p>:<p className="brief-note">具体产物见执行规格</p>}
        {t.acceptance?<details className="brief-check"><summary>看验收样例</summary><dl><div><dt>怎么试</dt><dd>{t.acceptance.action}</dd></div>
          <div><dt>预期</dt><dd>{t.acceptance.expected}</dd></div></dl>{t.checks>1&&<small>共 {t.checks} 条验收约定，完整条款见原规格。</small>}</details>:
          <small className="brief-note">{t.checks?'技术验收条款见原规格。':'未记录验收条款。'}</small>}</td>
    </tr>)}</tbody></table>;
  return <>
    <section className="brief-section"><h3 className="brief-heading">{numbered?'4.3 任务依赖图':'任务依赖图'}</h3>
      <figure className="brief-dependency"><figcaption>{graph.edges?'一条主要工作路径':'本轮工作之间未登记依赖'}</figcaption>
        {graph.edges?<><p className="brief-note">箭头表示后一步需要前一步。取任务数最多的一条路径，不表示工期；有多个上游时，以表中全部前置项为准。</p>
          <ol className="brief-path">{graph.path.map(id=>{const t=tasks.get(id)!;return <li key={id}><small>{id}</small><strong>{t.title}</strong></li>;})}</ol>
          {joins.length>0&&<div className="brief-joins"><strong>哪里要等多项工作</strong><ul>{joins.slice(0,2).map(t=><li key={t.id}><b>{t.title}</b> 要等 {t.dependsOn.map(id=>tasks.get(id)!.title).join('、')} 全部完成。</li>)}</ul>{joins.length>2&&<small>另有 {joins.length-2} 个汇合点，见下表。</small>}</div>}</>:
          <p className="brief-note">不按文档排列顺序补画箭头。能否开工还要核对各自的前置条件。</p>}
      </figure>
      {graph.edges>0&&<figure className="brief-dag"><figcaption>完整依赖分层 · 同层不代表相同工期</figcaption><p className="brief-note">每张卡片标出所有直接前置工作；同层任务不强制排序。</p><div className="brief-dag-layers">{levels.map((layer,i)=><div key={i} className="brief-dag-layer"><strong>依赖层 {i+1}</strong><div>{layer.map(t=><section className="brief-dag-task" key={t.id}><small>{t.id}</small><strong>{t.title}</strong><span>{t.dependsOn.length?'前置 '+t.dependsOn.join(' + '):'无前置工作'}</span></section>)}</div></div>)}</div></figure>}
    </section>
    <section className="brief-section"><h3 className="brief-heading">{numbered?'4.4 职责、依赖与交付':'职责、依赖与交付'}</h3>
      {table(sorted.slice(0,5),'按前置关系阅读；同层不代表排期，验收样例不是实测结果。')}
      {sorted.length>5&&<details className="brief-more"><summary>查看其余 {sorted.length-5} 个工作包</summary>{table(sorted.slice(5),'其余工作包及全部直接依赖')}</details>}
    </section>
  </>;
}
export function DeliveryApproach({work}:{work:PlanWorkMap}){
  return (work.approach.length||work.rollout.length)?<section className="brief-section"><h3 className="brief-heading">实施与交接要点</h3>
    <div className="brief-approaches">{[[work.approach,'实施方式'],[work.rollout,'发布安排']] .map(([items,label])=>Array.isArray(items)&&items.length>0&&<div key={String(label)}>
      <strong>{label}</strong><ul>{items.map((s,i)=><li key={i}>{s}</li>)}</ul>
    </div>)}</div><p className="brief-note">摘自本轮执行规格；这里只列主要安排，不代替发布与回退条款。</p></section>:null;
}
