import type { ArtifactExpectation, ArtifactVerification, NodeFacts, RunFacts, SavedTaskFiles } from './types.js';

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
  const expected=run.artifactExpectation;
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
    checks.push({...check,...meta});
  }
  const required=checks.filter(check=>check.blocking!==false);
  return {rule:'nonempty-files-v1',status:required.some(c=>c.status==='failed')?'failed':required.some(c=>c.status==='unavailable')?'unavailable':'passed',
    at,...(commit?{commit}:{}),...(delivery?{revision:delivery.revision}:{}),checks};
}
export function upstreamGateBlock(run:RunFacts,node:NodeFacts):string|undefined {
  if(!run.artifactGate)return;
  const seen=new Set<string>(), pending=[...node.dependsOn];
  // Integration must not bypass an unverified producer through a malformed or amended edge.
  if(node.action==='merge')pending.push(...Object.values(run.nodes).filter(n=>n.type==='implement').map(n=>n.id));
  while(pending.length){
    const id=pending.pop()!; if(seen.has(id))continue;seen.add(id);
    const dep=run.nodes[id]; if(!dep)return '找不到依赖任务：'+id;
    if(dep.type==='implement' && (!dep.finishedAt || dep.failureReason || dep.verification?.status!=='passed' ||
      !dep.publishedCommit || dep.publishedCommit!==dep.verification.commit || !dep.delivery?.revision || dep.delivery.revision!==dep.verification.revision))return '上游任务「'+dep.title+'」尚无当前提交的通过证据。';
    pending.push(...dep.dependsOn);
  }
}
