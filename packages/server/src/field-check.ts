import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isWorkspaceFilePath, type ArtifactExpectation, type ArtifactVerification, type RunFacts } from '@orchestrator/core';

const git=promisify(execFile);
const LIMIT=64*1024;
export function expectationApplies(nodes:readonly {id:string;type:string;deliverables?:readonly {path:string;kind?:string|undefined}[]|undefined}[], e:ArtifactExpectation):boolean {
  return nodes.some(n=>n.id===e.nodeId && n.type==='implement' && n.deliverables?.some(d=>d.path===e.path && d.kind!=='remove'));
}
export function acceptanceCaseOwners(
  nodes:readonly {id:string;type:string;deliverables?:readonly {path:string;kind?:string|undefined}[]|undefined}[],
  cases:Readonly<NonNullable<RunFacts['acceptanceCases']>>,
):string[]|null{
  const owners:string[]=[];
  for (const test of cases){
    const samePath=nodes.filter(n=>n.type==='implement' && n.deliverables?.some(d=>d.path.toLowerCase()===test.path.toLowerCase()));
    const owner=samePath[0];
    if (samePath.length!==1 || !owner?.deliverables?.some(d=>d.path===test.path && d.kind!=='remove'))return null;
    owners.push(owner.id);
  }
  return owners;
}
/** No producer shell, test script, SDK or network. Read a bounded immutable Git blob. */
export async function readExpectedField(run:RunFacts, sha:string, e:ArtifactExpectation):Promise<ArtifactVerification['checks'][number]> {
  const meta={path:e.path,field:e.field,expected:e.equals};
  if(!run.workspaceRoot || !isWorkspaceFilePath(e.path) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha))
    return {...meta,status:'unavailable',reason:'没有可读的固定版本。'};
  const opts={cwd:run.workspaceRoot,windowsHide:true,timeout:8000,maxBuffer:LIMIT+1024};
  const spec=sha+':'+e.path;
  const size=Number((await git('git',['cat-file','-s',spec],opts)).stdout.trim());
  if(!Number.isFinite(size)||size>LIMIT)return {...meta,status:'unavailable',reason:'文件超出 64 KiB 验证上限。'};
  const raw=(await git('git',['cat-file','blob',spec],opts)).stdout;
  return compareExpectedJson(raw,e);
}

export function compareExpectedJson(raw:string,e:Pick<ArtifactExpectation,'path'|'field'|'equals'>):ArtifactVerification['checks'][number] {
  const meta={path:e.path,field:e.field,expected:e.equals};
  let doc:unknown;
  try{doc=JSON.parse(raw);}catch{return {...meta,status:'failed',reason:'交付文件不是完整 JSON。'};}
  if(!doc || typeof doc!=='object' || Array.isArray(doc) || !Object.hasOwn(doc,e.field))return {...meta,status:'failed',reason:'缺少指定顶层字段。'};
  const v=(doc as Record<string,unknown>)[e.field];
  const scalar=v===null || typeof v==='number' || typeof v==='boolean' || typeof v==='string' && v.length<=256;
  return {...meta,...(scalar?{actual:v}:{}),status:v===e.equals?'passed':'failed',reason:v===e.equals?'固定字段值与预期一致。':'固定字段值或数据类型与预期不一致。'};
}
