import type { ArtifactExpectation, ArtifactVerification, NodeFacts, RunFacts, SavedTaskFiles } from './types.js';
import { candidatePassed, deliveryEvidenceFor, nodeArtifactExpectation } from './delivery-evidence.js';

type Check = ArtifactVerification['checks'][number];
export type FieldReader = (run:RunFacts, commit:string, expectation:ArtifactExpectation) => Promise<Check>;

/** Receipt is minted by the workflow, not by a model, its stdout, or a candidate test file. */
export async function checkDelivery(run:RunFacts, node:NodeFacts, at:string, commit?:string,
  delivery?:SavedTaskFiles, read?:FieldReader):Promise<ArtifactVerification> {
  const checks:Check[]=[];
  const content=node.deliverables??[];
  const bound=Boolean(commit && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit) && delivery?.revision);
  for(const item of content){
    const file=delivery?.files.find(f=>f.path===item.path);
    if(!bound) checks.push({path:item.path,status:'unavailable',reason:'未取得绑定提交的交付清单。'});
    else if(item.kind==='remove'){
      const ok=delivery!.removed.includes(item.path);
      checks.push({path:item.path,status:ok?'passed':'failed',reason:ok?'该提交中已移除指定文件。':'缺少删除记录。'});
    }else{
      const ok=Boolean(file && Number.isSafeInteger(file.bytes) && file.bytes>0);
      checks.push({path:item.path,status:ok?'passed':'failed',...(file?{bytes:file.bytes}:{}),reason:ok?'已保存的文件非空。':file?'文件为空。':'未交付指定文件。'});
    }
  }
  if(!content.length)checks.push({path:'',status:'failed',reason:'未声明可验收的交付文件。'});
  const expected=nodeArtifactExpectation(run,node);
  if(expected && expected.nodeId===node.id){
    const meta={path:expected.path,field:expected.field,expected:expected.equals};
    if(!content.some(i=>i.path===expected.path && i.kind!=='remove'))checks.push({...meta,status:'failed',reason:'固定的验收文件不在交付清单内。'});
    else if(!bound || !read)checks.push({...meta,status:'unavailable',reason:'没有可读取的提交或字段检查器。'});
    else try{checks.push(await read(run,commit!,expected));}
      catch{checks.push({...meta,status:'unavailable',reason:'不能读取该提交的 JSON 文件。'});}
  }
  for (const test of run.acceptanceCases ?? []) {
    if (!content.some(item => item.path === test.path && item.kind !== 'remove')) continue;
    const meta = {...(test.check ? {check:test.check} : {}),path:test.path,field:test.field,expected:test.equals,scenario:test.scenario,blocking:test.blocking};
    let check:Check;
    if (!bound || !read) check={...meta,status:'unavailable',reason:'没有可读取的提交或字段检查器。'};
    else try { check=await read(run,commit!,{nodeId:node.id,path:test.path,field:test.field,equals:test.equals,...(test.check ? {check:test.check} : {})}); }
    catch { check={...meta,status:'unavailable',reason:'不能读取该提交的 JSON 文件。'}; }
    // Never relabel a response for another field/operator as this frozen test.
    if (check.path !== test.path || check.field !== test.field || check.expected !== test.equals ||
        (check.status === 'passed' && (check.check !== test.check || check.actual !== test.equals))) {
      checks.push({ ...meta, status: 'unavailable', reason: '检查器回执与冻结用例不一致。' });
    } else checks.push({...check,...meta});
  }
  const required=checks.filter(check=>check.blocking!==false);
  const receipt: ArtifactVerification = {rule:'nonempty-files-v1',status:required.some(c=>c.status==='failed')?'failed':required.some(c=>c.status==='unavailable')?'unavailable':'passed',
    at,...(commit?{commit}:{}),...(delivery?{revision:delivery.revision}:{}),checks};
  if (receipt.status === 'passed' && !candidatePassed(run, node, delivery, receipt)) {
    receipt.status = 'unavailable';
    checks.push({path:'', status:'unavailable', reason:'交付清单或检查明细与冻结的验收要求不一致。'});
  }
  return receipt;
}

export function upstreamGateBlock(run: RunFacts, node: NodeFacts): string | undefined {
  return gateForRun(run)?.block(node);
}

/** Reuse only while reading this snapshot, never across runs or events. */
export function gateForRun(run: RunFacts) {
  if (!run.artifactGate && !run.controlVersion && !Object.values(run.nodes).some(n=>n.evidenceStale || n.completion && n.completion.mode!=='agent')) return;
  const evidence = deliveryEvidenceFor(run);
  const passed = (node: NodeFacts) => evidence(node) === 'passed';
  return { passed, block: (node: NodeFacts) => findBlock(run, node, passed) };
}

export function changedHandoffInputs(run:RunFacts,node:NodeFacts) {
  return (node.handoff?.consumedInputs??[]).filter(input=>{
    const current=run.nodes[input.nodeId];
    return current?.controlEpoch && current.publishedCommit!==input.commit;
  });
}

function findBlock(run: RunFacts, node: NodeFacts, passed: (node: NodeFacts) => boolean): string | undefined {
  // A preserved intermediate task may already be finished before the targeted
  // producer reruns. A reopened gate still joins the original repair targets.
  const validating=node.type==='review'||node.type==='approval'||node.action==='merge';
  // All nodes in evidenceStale.nodeIds are reset together as one repair wave.
  // A repair root must not wait for another root in the same wave. The actual
  // DAG dependency check below still serializes dependent roots, for example
  // issue-register before evidence-pack. Without this distinction two roots
  // would each see the other as unfinished and neither could become ready.
  const repairRoots=new Set(node.evidenceStale?.nodeIds??[]);
  for(const id of node.evidenceStale?.nodeIds??[]){
    if(repairRoots.has(node.id))continue;
    const input=run.nodes[id];
    if(!input?.finishedAt||input.failureReason)return '等待返工任务「'+(input?.title??id)+'」重新完成。';
  }
  const seen=new Set<string>(), pending=[...node.dependsOn], changed:NodeFacts[]=[];
  // Integration must not bypass an unverified producer through a malformed or amended edge.
  if(node.action==='merge')pending.push(...Object.values(run.nodes).filter(n=>n.type==='implement').map(n=>n.id));
  while(pending.length){
    const id=pending.pop()!; if(seen.has(id))continue;seen.add(id);
    const dep=run.nodes[id]; if(!dep)return '找不到依赖任务：'+id;
    if(dep.completion && dep.completion.mode!=='agent'){
      const visited=new Set<string>(),stack=[...dep.dependsOn];
      while(stack.length){
        const key=stack.pop()!;if(visited.has(key))continue;visited.add(key);
        const prior=run.nodes[key];if(!prior)return '找不到依赖任务：'+key;
        if((prior.type==='approval'||prior.type==='review'||prior.action==='merge')&&(!prior.finishedAt||prior.failureReason ||
          prior.type==='review'&&prior.verdict!=='approved'))return '人工完成不能替代上游审查、审批或发布：「'+prior.title+'」尚未通过。';
        stack.push(...prior.dependsOn);
      }
    }
    if(dep.type==='implement' && dep.completion && dep.completion.mode!=='agent'){
      // Write scopes are not a declaration that every following task consumes
      // a file. For real consumers and protected gates, name the missing input.
      const paths=(dep.deliverables??[]).map(d=>d.path);
      const shared=paths.filter(path=>node.files.includes(path));
      if((validating && (paths.length || run.requireDeliverables || run.artifactGate)) || shared.length)
        return '上游「'+dep.title+'」仅被手动完成或跳过，未提供真实交付：'+((shared.length?shared:paths).join('、')||'缺少输入文件/提交')+'。';
    } else if (run.artifactGate && dep.type === 'implement' && !passed(dep)) return '上游任务「'+dep.title+'」尚无当前提交的通过证据。';
    if(validating && dep.finishedAt && changedHandoffInputs(run,dep).length)changed.push(dep);
    pending.push(...dep.dependsOn);
  }
  if(node.type==='review'||!changed.length)return;
  const ancestors=[...seen].map(id=>run.nodes[id]!).filter(Boolean);
  const reviews=ancestors.filter(n=>n.type==='review');
  const approvals=ancestors.filter(n=>n.type==='approval');
  for(const consumer of changed) {
    const ids=[consumer.id,...changedHandoffInputs(run,consumer).map(i=>i.nodeId)];
    const covers=(gate:NodeFacts)=>!!gate.finishedAt&&!gate.failureReason&&ids.every(id=>{
      const commit=run.nodes[id]?.publishedCommit;
      return !!commit && gate.verifiedInputs?.some(i=>i.nodeId===id && i.commit===commit);
    });
    if(reviews.length && !reviews.some(r=>r.verdict==='approved'&&covers(r)))
      return '保留的任务「'+consumer.title+'」使用过旧输入，须复审当前提交组合。';
    if(node.action==='merge' && approvals.length && !approvals.some(covers))return '保留的任务「'+consumer.title+'」需要对当前提交组合重新审批。';
  }
}
