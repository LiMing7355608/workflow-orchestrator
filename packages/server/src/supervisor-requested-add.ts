import { createHash } from 'node:crypto';
import { isWorkspaceFilePath, supervisorNodeLocked, type NodeFacts, type RunFacts } from '@orchestrator/core';
import type { SupervisorProposal } from './supervisor-turn.js';

type Command=NonNullable<SupervisorProposal['command']>;
type Amend=Extract<Command,{kind:'amend'}>;
// A small affirmative single-task grammar. General/conditional questions and
// vague follow-ups still go to the PM, never become authorization by themselves.
export function explicitAddTitle(text?:string) {
  const m=/^(?:(?:请|帮我|麻烦|改一下|改下)[，,\s]*)*(?:新加|新增|添加|加)(?:一个|个|一项)?(?:实现|实施)?节点[，,：:\s]*(?:(?:用来|用于|负责|去|来|搞一下|搞个|做一下|实现|完成|做)\s*)*[「“"]?([\p{L}\p{N}][\p{L}\p{N} +#._-]{0,79})[」”"]?[。！!]?$/u.exec(text?.trim()??'');
  const title=m?.[1]?.trim();
  return title && !/(?:如果|是否|不要|不用|取消|并且|然后|顺便|同时|但不|并删除|并修改)/u.test(title)?title:undefined;
}
const baseTitle=(s:string)=>s.replace(/^(?:(?:实现|新增|添加|补充|编写|开发|增加)\s*)+/,'').trim();
const same=(a:string,b:string)=>baseTitle(a)===baseTitle(b);
const stableId=(title:string)=>'requested-'+createHash('sha256').update(title).digest('hex').slice(0,16);
const hasTask=(run:RunFacts,title:string)=>Object.values(run.nodes).some(n=>n.type==='implement'&&same(n.title,title));
function shape(run:RunFacts,title:string,add:Extract<Amend['operations'][number],{kind:'add'}>['node'],ops:Amend['operations']):Amend {
  if(hasTask(run,title))throw new Error('已有同名实施节点「'+title+'」，不会重复添加。');
  return {kind:'amend',reason:'用户要求新增「'+title+'」',operations:[{kind:'add',node:{...add,title,
    description:'按用户要求实现「'+title+'」，遵循已确认项目约定。',acceptance:['验证「'+title+'」符合本轮已有接口和交付约定。']}},...ops]};
}
export function prepareRequestedAmendment(run:RunFacts,title:string,command:Command):Amend {
  if(command.kind!=='amend')throw new Error('本次仅要求新增「'+title+'」，未执行其他命令。');
  const adds=command.operations.filter(op=>op.kind==='add'),add=adds[0]?.node;
  if(adds.length!==1||!add||add.type!=='implement'||!same(add.title,title))throw new Error('提案未准确对应单个新增实施节点「'+title+'」。');
  const updates:Amend['operations']=[];
  for(const op of command.operations)if(op.kind==='update'){
    const old=run.nodes[op.nodeId],deps=op.patch.dependsOn;
    if(!old || Object.keys(op.patch).length!==1 || !deps || !deps.includes(add.id) ||
       !old.dependsOn.every(id=>deps.includes(id)) || deps.length!==old.dependsOn.length+1)
      throw new Error('提案含本次请求以外的改动；仅允许向未开工的后续节点补上新依赖。');
    updates.push(op);
  }
  // If the model omitted concrete paths, only fill from an unambiguous,
  // directly named, already-authorized module contract. Never infer new paths.
  const donors=add.dependsOn.map(id=>run.nodes[id]).filter((n):n is NodeFacts=>!!n&&n.type==='implement');
  const donor=donors.length===1?donors[0]:undefined;
  const inherited=donor&&moduleContract(donor);
  const node={...add};
  if(donor && node.agentId===donor.agentId){
    node.modelSlot??=donor.modelSlot as typeof node.modelSlot;
    node.meetingRoleId??=donor.meetingRoleId as typeof node.meetingRoleId;
  }
  if(inherited&&!node.files.length)node.files=inherited.files;
  if(!node.deliverables?.length&&inherited && node.files.some(f=>f===inherited.primary))
    node.deliverables=[{path:inherited.primary}];
  return shape(run,title,node,updates);
}
function moduleContract(n:NodeFacts){
  if(!n.agentId||!n.files.length||n.files.length>8||!n.files.every(isWorkspaceFilePath) ||
     !n.deliverables?.length || n.deliverables.some(d=>d.kind==='remove'||!n.files.includes(d.path)))return;
  const all=n.deliverables.map(d=>d.path);
  const code=all.filter(path=>/\.(?:py|tsx?|jsx?|go|rs|java|kt|cpp|cc|c)$/i.test(path) &&
    !/(?:^|\/)(?:tests?|__tests__|__init__\.py|test_[^/]+)(?:\/|$)|(?:\.test|\.spec|_test)\.[^/]+$/i.test(path));
  if(code.length===1)return {files:[...n.files],primary:code[0]!};
}
// A single explicit implement request can be satisfied without model-generated
// authority when one unambiguously related existing module supplies its exact
// file grant. Ambiguity, historical duplicates or locked consumers fail closed.
export function simpleRequestedAmendment(run:RunFacts,title:string):Amend|undefined {
  if(hasTask(run,title))return;
  const words=[...new Set(title.toLowerCase().match(/[a-z0-9]{3,}/g)??[])];
  const pairs=[...new Set([...title].slice(1).map((c,i)=>title[i]!+c).filter(s=>/^\p{Script=Han}{2}$/u.test(s)))];
  const donors=Object.values(run.nodes).filter(n=>n.type==='implement').map(n=>({n,contract:moduleContract(n),
    score:[...words,...pairs].filter(s=>n.title.toLowerCase().includes(s)).length})).filter(x=>x.score&&x.contract)
    .sort((a,b)=>b.score-a.score);
  const best=donors[0];if(!best?.contract || best.score===donors[1]?.score)return;
  const donor=best.n,children=Object.values(run.nodes).filter(n=>n.dependsOn.includes(donor.id));
  if(!children.length||children.some(n=>supervisorNodeLocked(run,n.id)))return;
  const nodeId=stableId(title);
  if(Object.hasOwn(run.nodes,nodeId))return;
  return shape(run,title,{id:nodeId,type:'implement',agentId:donor.agentId!,modelSlot:donor.modelSlot as 'I1'|undefined,
    meetingRoleId:donor.meetingRoleId,description:'',title,files:best.contract.files,
    deliverables:[{path:best.contract.primary}],dependsOn:[donor.id],maxAttempts:donor.maxAttempts},
    children.map(n=>({kind:'update',nodeId:n.id,patch:{dependsOn:[...n.dependsOn,nodeId]}})));
}
