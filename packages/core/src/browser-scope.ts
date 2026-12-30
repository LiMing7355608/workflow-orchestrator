import type { DagAmendment, NodeFacts, RunFacts } from './types.js';

export interface BrowserScopeProof {
  nodeId: string;
  failedAt: string;
  /** A distinct pause boundary is pinned to the proof when present. */
  pausedAt?:string;
  unavailable: 'chrome';
  selected: 'edge';
  matrixPath: string;
  matrixSha256: string;
  /** Hash of the exact original saved paths, byte counts and SHA256s. */
  recoveryDigest?: string;
  // These are the previously declared Edge captures that were actually read;
  // not a statement that the entire new matrix has passed.
  observed: Array<{ path:string; sha256:string; bytes:number }>;
}

const hash=/^[a-f0-9]{64}$/;
const chromeCapture=/^((?:[A-Za-z0-9_.-]+\/)+)chrome-([1-9][0-9]{2,4})-([A-Za-z0-9][A-Za-z0-9_.-]*)\.png$/;
const safeSegment=(p:string)=>!p.split('/').some(v=>v==='.'||v==='..');
export function replacementCapture(path:string):string|undefined {
  if(!safeSegment(path))return;
  const m=chromeCapture.exec(path);if(!m)return;
  return m[1]+'edge-'+m[2]+'-'+m[3]+'.png';
}
function downstream(run:RunFacts,id:string) {
  const seen=new Set([id]);let changed=true;
  while(changed){changed=false;for(const n of Object.values(run.nodes))if(!seen.has(n.id)&&n.dependsOn.some(p=>seen.has(p))){seen.add(n.id);changed=true;}}
  seen.delete(id);return [...seen];
}

export interface BrowserScopePlan {
  node:NodeFacts; amendment:DagAmendment; removed:string[]; replacements:string[];
  existing:string[];
}

/** This narrow change changes browser screenshot requirements only. It does
 * not reset the failed attempt, alter approvals, publish evidence, or retry. */
export function browserScopePlan(run:RunFacts,nodeId:string):BrowserScopePlan|undefined {
  const n=Object.hasOwn(run.nodes,nodeId)?run.nodes[nodeId]:undefined;
  if(!run.supervisor || !run.frozenAt || run.completedAt ||
     run.supervisor.awaitingConfirmation || !n || n.type!=='implement' || !n.failureReason || !n.finishedAt ||
     n.delivery || n.publishedCommit || n.mergeReceipt || n.publication ||
     Object.values(run.nodes).some(v=>v.startedAt&&!v.finishedAt) ||
     downstream(run,nodeId).some(d=>run.nodes[d]!.attempts>0||run.nodes[d]!.startedAt||run.nodes[d]!.finishedAt))
    return;
  // Only a pause AFTER this exact terminal failure may be held open for a
  // contract-only revision. A pre-failure or invalid pause cannot be used
  // to edit a running/interrupted task. Revisions never clear the pause.
  if(run.pausedAt!==undefined&&(!Number.isFinite(Date.parse(run.pausedAt))||
      !Number.isFinite(Date.parse(n.finishedAt))||Date.parse(run.pausedAt)<=Date.parse(n.finishedAt)))return;
  const declared=n.deliverables??[],files=n.files??[],acceptance=n.acceptance??[];
  const removed=declared.filter(d=>replacementCapture(d.path)!==undefined).map(d=>d.path);
  if(!removed.length||removed.length>60||new Set(removed).size!==removed.length ||
     removed.some(p=>!files.includes(p))||declared.some(d=>removed.includes(d.path)&&d.kind==='remove'))return;
  const prefix='节点产物保存失败：未找到已写入的交付文件。';
  if(!n.failureReason.startsWith(prefix))return;
  const failurePaths=n.failureReason.slice(prefix.length).split('、');
  if(failurePaths.length!==removed.length||new Set(failurePaths).size!==removed.length||failurePaths.some(p=>!removed.includes(p)))return;
  const replacements=removed.map(p=>replacementCapture(p)!);
  if(new Set(replacements).size!==replacements.length)return;
  // At least one matching Edge capture must already have been part of the
  // same frozen contract (prevents arbitrary evidence-family replacement).
  const existing=replacements.filter(p=>declared.some(d=>d.path===p&&d.kind!=='remove'));
  if(!existing.length||existing.some(p=>!files.includes(p))||replacements.some(p=>declared.some(d=>d.path===p&&d.kind==='remove')))return;
  // Deliberately require a specific browser-matrix grammar. No general
  // acceptance deletion, editing of arbitrary prose, or model interpretation.
  const rows=acceptance.map((v,i)=>({v,i})).filter(x=>/用 Chrome 和 Edge[，,]/.test(x.v)&&x.v.includes('用 Chrome')&&/截图/.test(x.v));
  if(rows.length!==1||acceptance.some((v,i)=>i!==rows[0]!.i&&/Chrome/i.test(v)))return;
  const before=rows[0]!.v;
  const after=before.replace('用 Chrome 和 Edge','用 Edge').replace(/用 Chrome(?=[，。；,. ;])/g,'用 Edge');
  if(after===before||/Chrome/i.test(after))return;
  const nextAcceptance=acceptance.map((v,i)=>i===rows[0]!.i?v===before?after:v:v);
  const nextFiles=[...new Set(files.map(p=>replacementCapture(p)??p))];
  const nextDeliverables=declared.filter(d=>!removed.includes(d.path));
  for(const d of declared.filter(d=>removed.includes(d.path))){
    const path=replacementCapture(d.path)!;if(nextDeliverables.some(x=>x.path===path))continue;
    nextDeliverables.push({...d,path,...(d.description&&{description:d.description.replace(/Chrome/g,'Edge')})});
  }
  if(nextDeliverables.length!==declared.length-existing.length||nextFiles.length>files.length)return;
  const fields=[
    {field:'files',from:JSON.stringify(files),to:JSON.stringify(nextFiles)},
    {field:'deliverables',from:JSON.stringify(declared),to:JSON.stringify(nextDeliverables)},
    {field:'acceptance',from:JSON.stringify(acceptance),to:JSON.stringify(nextAcceptance)},
  ];
  return {node:n,removed,replacements,existing,amendment:{kind:'update-node',nodeId,contractVersion:1,fields,
    node:{...n,files:nextFiles,deliverables:nextDeliverables,acceptance:nextAcceptance}}};
}
export function browserScopeMatches(run:RunFacts,plan:BrowserScopeProof,amendment:DagAmendment):boolean {
  if(!plan||typeof plan.matrixPath!=='string'||typeof plan.matrixSha256!=='string'||plan.unavailable!=='chrome'||plan.selected!=='edge'||!hash.test(plan.matrixSha256)||
     (plan.recoveryDigest!==undefined && !hash.test(plan.recoveryDigest)) || !safeSegment(plan.matrixPath)||!Array.isArray(plan.observed)||plan.observed.length>60||
     plan.observed.some(x=>!x||typeof x.path!=='string'||typeof x.sha256!=='string'))return false;
  const expect=browserScopePlan(run,plan.nodeId);
  if(!expect||expect.node.finishedAt!==plan.failedAt||plan.pausedAt!==run.pausedAt||!expect.node.deliverables?.some(d=>d.path===plan.matrixPath&&d.kind!=='remove')||
     JSON.stringify(amendment)!==JSON.stringify(expect.amendment)||plan.observed.length!==expect.existing.length||
     new Set(plan.observed.map(x=>x.path)).size!==expect.existing.length)return false;
  return plan.observed.every(x=>expect.existing.includes(x.path)&&hash.test(x.sha256)&&Number.isSafeInteger(x.bytes)&&x.bytes>8);
}
