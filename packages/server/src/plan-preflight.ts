import { planAdmission, writeScopeConflict, type RunFacts } from '@orchestrator/core';
import type { Dag } from '@orchestrator/planner';
import { missingApplicationMerges, missingEntryMessage } from './application-integrity.js';
import { expectationApplies } from './field-check.js';

export interface PreflightIssue {
  code: 'write_overlap' | 'no_write_scope' | 'missing_delivery' | 'missing_acceptance' | 'missing_case_owner' | 'duplicate_case_owner' | 'missing_application_entry';
  severity: 'block' | 'warning';
  nodeIds: string[];
  title: string;
  detail: string;
}

export function serviceConcurrency() {
  const limit = Number(process.env.AGENT_CONCURRENCY);
  return Number.isSafeInteger(limit) && limit > 0 ? limit : 2;
}

/** Deterministic draft checks; the Agent review and the runtime scheduler remain independent. */
export function preflightPlan(dag:Dag, run:Pick<RunFacts,'requireDeliverables'|'applicationGate'|'artifactGate'|'artifactExpectation'|'acceptanceCases'|'concurrency'>) {
  const issues:PreflightIssue[]=[];
  const blocking=run.requireDeliverables||Boolean(run.artifactGate);
  const nodes=new Map(dag.nodes.map(n=>[n.id,n]));
  const implement=dag.nodes.filter(n=>n.type==='implement');
  function add(code:PreflightIssue['code'],severity:PreflightIssue['severity'],nodeIds:string[],title:string,detail:string){
    issues.push({code,severity,nodeIds,title,detail});
  }
  for(const n of dag.nodes){
    if(n.type==='implement'&&!n.files.length)
      add('no_write_scope','warning',[n.id],'未声明写入范围','调度器会把此任务当作可能写入整个项目；请补充分工路径。');
    if(n.type==='implement'&&!n.deliverables?.length)
      add('missing_delivery',blocking?'block':'warning',[n.id],'未声明交付物','为实施任务指定要交付或移除的文件。');
    if((n.type==='implement'||n.type==='review')&&!n.acceptance?.some(s=>s.trim()))
      add('missing_acceptance',blocking?'block':'warning',[n.id],'缺少验收条件','补充可核对的结果或通过条件。');
  }
  if (run.applicationGate) {
    const missing = missingApplicationMerges(dag);
    if (missing.length) add('missing_application_entry', 'block', missing, '未声明应用入口', missingEntryMessage);
  }
  const byPath=new Map<string,string[]>();
  for(const test of run.acceptanceCases??[])byPath.set(test.path,[...(byPath.get(test.path)??[]),test.scenario]);
  for(const [path,scenarios] of byPath){
    const owners=implement.filter(n=>n.deliverables?.some(d=>d.path.toLowerCase()===path.toLowerCase()));
    if(owners.length===1 && owners[0]?.deliverables?.some(d=>d.path===path&&d.kind!=='remove'))continue;
    add(owners.length>1?'duplicate_case_owner':'missing_case_owner','block',owners.map(n=>n.id),
      owners.length>1?'多个任务声明同一验收文件':'验收文件缺少交付任务',
      path+' · '+scenarios.join('、')+'。请由唯一一个实施节点声明交付该文件，路径大小写必须与用例一致。');
  }
  if(run.artifactExpectation&&!expectationApplies(dag.nodes,run.artifactExpectation)){
    const t=run.artifactExpectation;
    add('missing_case_owner','block',nodes.has(t.nodeId)?[t.nodeId]:[],'固定验收文件未绑定',t.path+' 必须由实施节点 '+t.nodeId+' 声明交付。');
  }
  const ancestors=new Map<string,Set<string>>();
  for(const n of implement){
    const seen=new Set<string>(),queue=[...n.dependsOn];
    while(queue.length){
      const id=queue.pop()!;
      if(seen.has(id))continue;
      seen.add(id);
      queue.push(...(nodes.get(id)?.dependsOn??[]));
    }
    ancestors.set(n.id,seen);
  }
  const limit = run.concurrency ?? serviceConcurrency();
  let conflictCount=0;
  if(limit!==1)for(let i=0;i<implement.length;i++)for(let j=i+1;j<implement.length;j++){
    const a=implement[i]!, b=implement[j]!;
    if(ancestors.get(a.id)?.has(b.id)||ancestors.get(b.id)?.has(a.id)||!writeScopeConflict(a,b))continue;
    conflictCount++;
    if(conflictCount<=24)add('write_overlap','warning',[a.id,b.id],'并行任务写入范围重叠',
      '两项任务没有先后依赖，调度器会错开执行以避免同时写入。可拆开路径，或在确实需要时补上先后依赖。');
  }
  const roots = dag.nodes.filter(node => !node.dependsOn.length &&
    !(run.artifactGate && node.action === 'merge' && implement.length));
  const firstDispatch = planAdmission(roots, [], limit).preview;
  return {issues,additionalOverlaps:Math.max(0,conflictCount-24), firstDispatch};
}