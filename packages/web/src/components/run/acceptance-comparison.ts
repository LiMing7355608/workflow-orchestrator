import type { ArtifactScalar, ArtifactVerification, WorkflowNode, WorkflowRunDetail } from '../../types/workflow';
import { artifactEvidenceState } from './NodeArtifactEvidence';

type Check = ArtifactVerification['checks'][number];
type State = 'passed' | 'failed' | 'unverified' | 'missing';
type Kind = 'file' | 'remove' | 'field';
type Result = { status: State; nodeId?: string; title?: string; actual?: ArtifactScalar; reason?: string;
  commit?: string; revision?: string };
type Entry = { path: string; field?: string; expected?: ArtifactScalar; kind: Kind; result: Result; scenario?:string; blocking?:boolean };
type Change = 'improved' | 'regressed' | 'unverified' | 'different' | 'unchanged';
export type ComparisonRow = { key: string; path: string; field?: string; kind: Kind;
  before?: Entry; after?: Entry; change: Change };

const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

function checked(run:WorkflowRunDetail,node:WorkflowNode,check?:Check):Result {
  const state=artifactEvidenceState(node,run.artifactGate,run.artifactExpectation);
  const receipt=node.verification;
  const base={nodeId:node.id,title:node.title};
  if (!run.artifactGate || !receipt || receipt.rule!==run.artifactGate || !check || state==='stale' ||
      !receipt.revision || !sha.test(receipt.commit ?? '') ||
      (check.status==='passed' && state!=='passed' && state!=='failed') ||
      (check.status==='failed' && !(state==='failed' && node.status==='failed') && !(check.blocking===false && state==='passed' && node.status==='completed')) ||
      check.status==='unavailable') {
    return {...base,status:'unverified',reason:state==='stale'?'凭证属于旧提交或产物版本。':check?.status==='unavailable'?check.reason:undefined};
  }
  // Failed candidate receipts carry their own immutable identity; they are not a release.
  return {...base,status:check.status,actual:check.actual,reason:check.reason,commit:receipt.commit,revision:receipt.revision};
}

function entries(run:WorkflowRunDetail) {
  const map=new Map<string,Entry[]>();
  function add(node:WorkflowNode,path:string,kind:Kind,field?:string,expected?:ArtifactScalar,scenario?:string,blocking?:boolean){
    const key=JSON.stringify([path,field ?? null]);
    const items=map.get(key)??[];
    const checks=node.verification?.checks.filter(c=>c.path===path && c.field===field && (kind!=='field'||c.expected===expected) && c.scenario===scenario && c.blocking===blocking);
    items.push({path,kind,field,expected,scenario,blocking,result:checked(run,node,checks?.length===1?checks[0]:undefined)});
    map.set(key,items);
  }
  for(const node of run.nodes){
    if(node.type!=='implement')continue;
    for(const item of node.deliverables??[])add(node,item.path,item.kind==='remove'?'remove':'file');
    const expected=run.artifactExpectation;
    if(expected?.nodeId===node.id)add(node,expected.path,'field',expected.field,expected.equals);
    for(const test of run.acceptanceCases??[]){
      if(node.deliverables?.some(d=>d.path===test.path&&d.kind!=='remove'))
        add(node,test.path,'field',test.field,test.equals,test.scenario,test.blocking);
    }
  }
  return map;
}

export function compareAcceptance(previous:WorkflowRunDetail,current:WorkflowRunDetail) {
  const a=entries(previous),b=entries(current);
  const ruleChanged=previous.artifactGate!==current.artifactGate;
  const rows:ComparisonRow[]=[];
  for(const key of [...new Set([...a.keys(),...b.keys()])].sort()){
    const left=a.get(key)??[],right=b.get(key)??[];
    const [before]=left,[after]=right;
    const e=after??before;
    if(!e)continue;
    const duplicate=left.length>1||right.length>1;
    const different=ruleChanged||duplicate||!before||!after||before.kind!==after.kind||before.expected!==after.expected||before.scenario!==after.scenario||before.blocking!==after.blocking;
    const x=before?.result.status,y=after?.result.status;
    const change:Change=different?'different':x==='unverified'||y==='unverified'?'unverified':
      x==='failed'&&y==='passed'?'improved':x==='passed'&&y==='failed'?'regressed':'unchanged';
    rows.push({key,path:e.path,field:e.field,kind:e.kind,
      before:left.length>1?undefined:before,after:right.length>1?undefined:after,change});
  }
  return {ruleChanged,rows};
}