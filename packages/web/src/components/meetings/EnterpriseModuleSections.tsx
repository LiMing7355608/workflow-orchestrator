import type { EnterpriseModule,EnterpriseKind } from '../../../../core/src/enterprise-outline';
import type { EnterpriseReading } from '../../../../core/src/enterprise-reading';
import type { PlanWorkMap,WorkPackage } from '../../../../core/src/plan-work-map';

type Group={kind:EnterpriseKind;title:string;modules:EnterpriseModule[]};
const fieldName={scope:'业务要求',scenarios:'操作场景',architecture:'方案设计',experience:'交互要求',rollout:'交接安排'} as const;
function Numbered({n,title,level=3}:{n:string;title:string;level?:3|4|5}){
 const H=level===3?'h3':level===4?'h4':'h5';return <H className="brief-module-heading"><span>{n}</span> {title}</H>;
}
function TaskBody({task:e,reading,work}:{task:WorkPackage;reading:EnterpriseReading;work:PlanWorkMap}){
 const d=reading.taskDetails.find(t=>t.id===e.id)!,lookup=new Map(work.tasks.map(t=>[t.id,t]));
 return <div className="brief-detail-body brief-module-task-body">
    <dl className="brief-module-facts"><div><dt>责任角色</dt><dd>{e.owner} · {e.stage}</dd></div><div><dt>建设目标</dt><dd>{d.objective}</dd></div>
      <div><dt>前置任务</dt><dd>{e.dependsOn.map(id=>lookup.get(id)!.title).join('、')||'无'}</dd></div><div><dt>交付成果</dt><dd>{e.outputs.join('、')||'见原规格'}</dd></div></dl>
    {e.gate!=='none'&&<p className="brief-condition">确认前置条件后安排。</p>}
    {!!d.activities.length&&<div className="brief-module-sub"><strong>实施活动</strong><ul>{d.activities.map((s,i)=><li key={i}>{s}</li>)}</ul></div>}
    {!!d.omittedActivities&&<p className="brief-note">另有 {d.omittedActivities} 项技术活动在原规格中。</p>}
    {!!d.acceptance.length&&<div className="brief-module-sub"><strong>验收约定</strong><table className="brief-table brief-verification"><thead><tr><th scope="col">如何验收</th><th scope="col">通过条件</th></tr></thead><tbody>{d.acceptance.map((a,i)=><tr key={i}><td>{a.action}</td><td>{a.expected}</td></tr>)}</tbody></table></div>}
    {!!d.omittedChecks&&<p className="brief-note">另有 {d.omittedChecks} 项技术验收在原规格中。</p>}
 </div>;
}
function TaskPanel({n,task,reading,work,level=4}:{n:string;task:WorkPackage;reading:EnterpriseReading;work:PlanWorkMap;level?:3|4|5}){
 return <details className="brief-detail brief-task-card brief-project-module"><summary><Numbered n={n} title={task.id+' · '+task.title} level={level}/></summary><TaskBody task={task} reading={reading} work={work}/></details>;
}
export function ModulePanels({group,chapter,reading,work,parent}:{group:Group;chapter:number;reading:EnterpriseReading;work:PlanWorkMap;parent?:string}){
 const byId=new Map(work.tasks.map(t=>[t.id,t]));
 return <div className="brief-module-list">{group.modules.map((m,i)=>{
   const n=(parent??String(chapter))+'.'+(i+1),level=parent?4:3;
   if(!m.refs.length&&m.taskIds.length===1&&m.title===byId.get(m.taskIds[0]!)?.title)return <TaskPanel n={n} level={level} key={n} task={byId.get(m.taskIds[0]!)!} reading={reading} work={work}/>;
   return <details className="brief-detail brief-project-module" key={n}><summary><Numbered n={n} title={m.title} level={level}/></summary>
      <div className="brief-detail-body brief-module-content">
        {m.refs.map((r,j)=><div className="brief-module-reference" key={j}><strong>{fieldName[r.field]}</strong><p>{(()=>{const source=reading[r.field][r.index]!,label=/^([^：:]{2,60})[：:]\s*(.+)$/u.exec(source);return label&&[m.title,'前端'+m.title,'后端'+m.title].includes(label[1]!)?label[2]:source;})()}</p></div>)}
        {m.taskIds.map((tid,j)=><TaskPanel n={n+'.'+(j+1)} level={parent?5:4} key={tid} task={byId.get(tid)!} reading={reading} work={work}/>)}
      </div></details>;
 })}</div>;
}
export function ModuleChapter({group,chapter,reading,work}:{group:Group;chapter:number;reading:EnterpriseReading;work:PlanWorkMap}){
 return <section className="brief-project-chapter">
  <h2 className="brief-chapter"><span>{String(chapter).padStart(2,'0')}</span> {group.title}</h2>
  <details className="brief-detail brief-project-group"><summary>展开 {group.modules.length} 个模块 · 查看设计、实施与验收条款</summary><div className="brief-detail-body"><ModulePanels group={group} chapter={chapter} reading={reading} work={work}/></div></details>
 </section>;
}
