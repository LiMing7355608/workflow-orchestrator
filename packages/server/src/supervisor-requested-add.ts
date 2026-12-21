import { createHash } from 'node:crypto';
import { isWorkspaceFilePath, supervisorNodeLocked, type NodeFacts, type RunFacts } from '@orchestrator/core';
import type { SupervisorProposal } from './supervisor-turn.js';

type Command=NonNullable<SupervisorProposal['command']>;
type Amend=Extract<Command,{kind:'amend'}>;
type AddNode=Extract<Amend['operations'][number],{kind:'add'}>['node'];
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
// Only a whole, affirmative module heading is recognized here. In particular,
// never use descriptions, incidental substrings, file names alone or a translation.
function moduleSubject(title:string):string|undefined {
  const match=/^(?:实现|编写|开发)(?:[一二三四五六七八九十0-9]+(?:种|类))?([\p{Script=Han}]{2,40}?)(?:算法)?(?:与|及|和)单元测试$/u.exec(title.trim());
  return match?.[1];
}
const hasTask=(run:RunFacts,title:string)=>Object.values(run.nodes).some(n=>n.type==='implement'&&
  (same(n.title,title)||moduleSubject(n.title)===baseTitle(title)));
function shape(run:RunFacts,title:string,add:AddNode,ops:Amend['operations']):Amend {
  if(hasTask(run,title))throw new Error('已有同名实施节点「'+title+'」，不会重复添加。');
  return {kind:'amend',reason:'用户要求新增「'+title+'」',operations:[{kind:'add',node:{...add,title,
    description:'按用户要求实现「'+title+'」，遵循已确认项目约定。',acceptance:['验证「'+title+'」符合本轮已有接口和交付约定。']}},...ops]};
}
export function prepareRequestedAmendment(run:RunFacts,title:string,command:Command):Amend {
  if(command.kind!=='amend')throw new Error('本次仅要求新增「'+title+'」，未执行其他命令。');
  const adds=command.operations.filter(op=>op.kind==='add'),add=adds[0]?.node;
  if(adds.length!==1||!add||add.type!=='implement'||!same(add.title,title))throw new Error('提案未准确对应单个新增实施节点「'+title+'」。');
  if(add.deliverables?.some(d=>d.kind==='remove'))throw new Error('本次仅要求新增任务，不能附带删除交付文件。');
  if(command.operations.some(op=>op.kind==='remove'))throw new Error('新增请求不能附带删除节点。');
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
  // Do not infer an implementation module from arbitrary shared substrings
  // (e.g. a common verb in the middle of two unrelated titles). Match a
  // specific terminal topic, and require exactly one donor, not a best guess.
  const tail=title.trim().toLowerCase().match(/(?:\p{Script=Han}{2}|[a-z][a-z0-9]{2,})$/u)?.[0];
  if(!tail || /^(?:模块|实现|接口|功能|服务|测试|工具|系统|节点|代码|任务|数据|文档|module|tool|service|tests?|node|code|task|data)$/i.test(tail))return;
  const terminal=(n:NodeFacts)=>/^[a-z]/.test(tail)
    ? n.title.toLowerCase().split(/[^a-z0-9]+/).at(-1)===tail : n.title.trim().endsWith(tail);
  // Real plans also use headings such as “实现三种排序算法与单元测试”. After
  // removing those strictly grammatical wrappers only an EXACT subject counts.
  // Count ambiguous contracts before eligibility checks: never choose a winner.
  const candidates=Object.values(run.nodes).filter(n=>n.type==='implement' &&
    (terminal(n)||moduleSubject(n.title)===tail));
  if(candidates.length!==1)return;
  const donor=candidates[0]!,contract=moduleContract(donor);
  if(!contract)return;
  const qualified=!terminal(donor);
  if(qualified){
    // The qualified-heading form must be a dedicated single-module grant, not
    // a hardening/integration task writing several production modules. Tests
    // must correspond to the very same module and be explicit deliverables.
    const stem=(path:string)=>path.split('/').at(-1)!.replace(/\.[^.]+$/,'');
    const primary=stem(contract.primary);
    if(!donor.files.every(f=>donor.deliverables?.some(d=>d.path===f) && (f===contract.primary ||
      ['test_'+primary,primary+'_test',primary+'.test',primary+'.spec',primary+'Test'].includes(stem(f)))))return;
  }
  const children=Object.values(run.nodes).filter(n=>n.dependsOn.includes(donor.id));
  if(!children.length||(qualified && children.length!==1)||children.some(n=>supervisorNodeLocked(run,n.id)))return;
  const nodeId=stableId(title);
  if(Object.hasOwn(run.nodes,nodeId))return;
  return shape(run,title,{id:nodeId,type:'implement',agentId:donor.agentId!,modelSlot:donor.modelSlot as AddNode['modelSlot'],
    meetingRoleId:donor.meetingRoleId,description:'',title,files:contract.files,
    deliverables:[{path:contract.primary}],dependsOn:[donor.id],maxAttempts:donor.maxAttempts},
    children.map(n=>({kind:'update',nodeId:n.id,patch:{dependsOn:[...n.dependsOn,nodeId]}})));
}
