import { layoutDag, type DagPosition } from '../../lib/dag-layout';
import { grantSlot } from '../../lib/model-grants';
import type { GraphOp, TaskFields } from '../../lib/run-supervisor';
import type { WorkflowNode, WorkflowRunDetail } from '../../types/workflow';

export interface CanvasDraft { nodes:WorkflowNode[]; positions:Record<string,DagPosition> }
export type Link = {source:string;target:string};
export const draftLinks = (nodes:WorkflowNode[]):Link[] => nodes.flatMap(n=>n.dependsOn.map(source=>({source,target:n.id})));
export const autoLayout = (nodes:WorkflowNode[])=>Object.fromEntries(layoutDag(nodes,draftLinks(nodes),{nodeWidth:266,nodeHeight:124,horizontalGap:58,verticalGap:75}));
export function makeDraft(run:WorkflowRunDetail):CanvasDraft {
  const positions=autoLayout(run.nodes);
  run.nodes.forEach(n=>{if(n.position)positions[n.id]=n.position;});
  return {nodes:structuredClone(run.nodes),positions};
}
export function grantsFor(run:WorkflowRunDetail,type:WorkflowNode['type']) {
  if(type!=='implement'&&type!=='review')return [];
  const grants=run.modelGrants?.[type];
  if(grants?.length)return grants.map((g,i)=>({agentId:g.agentId,modelSlot:grantSlot(type,i),label:g.agentId+' · '+g.model}));
  return [...new Set(run.nodes.filter(n=>n.type===type&&n.agentId).map(n=>n.agentId!))].map(agentId=>({agentId,modelSlot:undefined,label:agentId}));
}
export function newNode(draft:CanvasDraft,run:WorkflowRunDetail,copy?:WorkflowNode,kind:'implement'|'review'='implement'):WorkflowNode {
  const prefix=copy?copy.id+'-copy':kind==='review'?'review':'task';
  let i=1;while(draft.nodes.some(n=>n.id===prefix+'-'+i))i++;
  const type=copy?.type??kind;const g=grantsFor(run,type)[0];
  return {id:prefix+'-'+i,type,title:copy?copy.title+'（副本）':'新任务',description:copy?.description??'',agent:copy?.agent??g?.agentId??'',
    agentId:copy?.agentId??g?.agentId,modelSlot:copy?.modelSlot??g?.modelSlot,meetingRoleId:copy?.meetingRoleId??(run.meetingTeam?.length?'general':undefined),
    files:[...copy?.files??[]],deliverables:structuredClone(copy?.deliverables??[]),acceptance:[...copy?.acceptance??[]],
    dependsOn:[...copy?.dependsOn??[]],maxAttempts:copy?.maxAttempts??3,status:'pending',attempts:0};
}
export function updateTask(d:CanvasDraft,id:string,patch:Partial<WorkflowNode>):CanvasDraft {
  return {...d,nodes:d.nodes.map(n=>n.id===id?{...n,...patch}:n)};
}
export function deleteTask(d:CanvasDraft,id:string):CanvasDraft {
  const positions={...d.positions}; delete positions[id];
  return {positions,nodes:d.nodes.filter(n=>n.id!==id).map(n=>n.dependsOn.includes(id)?{...n,dependsOn:n.dependsOn.filter(v=>v!==id)}:n)};
}
export function reachable(nodes:WorkflowNode[],id:string) {
  const seen=new Set<string>();const stack=[id];const children=new Map<string,string[]>();
  nodes.forEach(n=>n.dependsOn.forEach(dep=>{const group=children.get(dep);if(group)group.push(n.id);else children.set(dep,[n.id]);}));
  while(stack.length){const current=stack.pop()!;for(const child of children.get(current)??[])if(!seen.has(child)){seen.add(child);stack.push(child);}}
  return [...seen];
}
export function unplug(d:CanvasDraft,e:Link) {
  const n=d.nodes.find(v=>v.id===e.target);
  return n?updateTask(d,n.id,{dependsOn:n.dependsOn.filter(id=>id!==e.source)}):d;
}
export function plug(d:CanvasDraft,e:Link,replace?:Link):CanvasDraft {
  const base=replace?unplug(d,replace):d;
  const target=base.nodes.find(n=>n.id===e.target);
  if(!target||!base.nodes.some(n=>n.id===e.source))throw new Error('依赖端点不存在。');
  if(e.source===e.target)throw new Error('不能连接节点自身。');
  if(target.dependsOn.includes(e.source))throw new Error('该依赖线已存在。');
  if(reachable(base.nodes,e.target).includes(e.source))throw new Error('连线会形成循环依赖。');
  return updateTask(base,e.target,{dependsOn:[...target.dependsOn,e.source]});
}
const editableFields=['title','description','dependsOn','files','agentId','modelSlot','acceptance','deliverables','meetingRoleId','maxAttempts'] as const;
export function draftChanges(base:CanvasDraft,d:CanvasDraft) {
  const original=new Map(base.nodes.map(n=>[n.id,n]));
  const operations:GraphOp[]=[];
  for(const n of d.nodes) {
    const old=original.get(n.id),add=!old,patch:Partial<TaskFields>={};
    for(const field of editableFields) {
      if(n[field]!==undefined && (add || JSON.stringify(n[field])!==JSON.stringify(old[field]))) Object.assign(patch,{[field]:n[field]});
    }
    if(add){
      if(n.type!=='implement'&&n.type!=='review')throw new Error('只能新增或复制实现、审查节点。');
      operations.push({kind:'add',node:{id:n.id,type:n.type,title:n.title,description:n.description,agentId:n.agentId,dependsOn:n.dependsOn,files:n.files,...patch}});
    }else if(Object.keys(patch).length)operations.push({kind:'update',nodeId:n.id,patch});
  }
  for(const n of base.nodes)if(!d.nodes.some(v=>v.id===n.id))operations.push({kind:'remove',nodeId:n.id});
  const positions=Object.fromEntries(Object.entries(d.positions).filter(([id,p])=>!base.positions[id]||p.x!==base.positions[id]!.x||p.y!==base.positions[id]!.y));
  return {operations,positions};
}
export type History={past:CanvasDraft[];now:CanvasDraft;future:CanvasDraft[]};
export function change(h:History,now:CanvasDraft):History{return now===h.now?h:{past:[...h.past.slice(-59),h.now],now,future:[]};}
export function undo(h:History):History{return h.past.length?{past:h.past.slice(0,-1),now:h.past.at(-1)!,future:[h.now,...h.future]}:h;}
export function redo(h:History):History{return h.future.length?{past:[...h.past,h.now],now:h.future[0]!,future:h.future.slice(1)}:h;}
