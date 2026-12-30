/** Customer-facing projection. Nothing in this model grants execution or edits the sealed specification. */
export interface WorkPackage {
  id: string; title: string; stage: string; owner: string;
  dependsOn: string[]; gate: 'none' | 'direct' | 'upstream';
  outputs: string[]; acceptance?: { action: string; expected: string }; checks: number;
}
export interface PlanWorkMap {
  tasks: WorkPackage[];
  approach: string[];
  rollout: string[];
}
export const workId = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
type Node = Pick<WorkPackage,'id'|'dependsOn'>;
/** Deterministic topological depth, NOT dates or elapsed time. Ties retain source order.
 * Never fabricate a shortcut edge through a hidden node. Complexity O(V+E) within 36 source tasks. */
export function dependencyOrder(tasks: readonly Node[]) {
  if (!tasks.length || tasks.length > 36) return;
  const byId=new Map(tasks.map(t=>[t.id,t])),degree=new Map<string,number>(),children=new Map<string,string[]>();
  if(byId.size!==tasks.length)return;
  const queue:string[]=[], previous=new Map<string,string>(), depth=new Map<string,number>();
  let edges=0;
  for(const t of tasks){
    if(!workId.test(t.id)||t.dependsOn.length>36||new Set(t.dependsOn).size!==t.dependsOn.length)return;
    degree.set(t.id,t.dependsOn.length);depth.set(t.id,1);
    if(!t.dependsOn.length)queue.push(t.id);
    for(const p of t.dependsOn){if(p===t.id||!byId.has(p))return;const arr=children.get(p)??[];arr.push(t.id);children.set(p,arr);edges++;}
  }
  for(let i=0;i<queue.length;i++){
    const id=queue[i]!;
    for(const next of children.get(id)??[]){
      const d=depth.get(id)!+1;if(d>depth.get(next)!){depth.set(next,d);previous.set(next,id);}
      const n=degree.get(next)!-1;degree.set(next,n);if(!n)queue.push(next);
    }
  }
  if(queue.length!==tasks.length)return;
  const leaf=tasks.reduce((a,b)=>depth.get(a.id)!>=depth.get(b.id)!?a:b).id;
  const path:string[]=[];for(let id:string|undefined=leaf;id;id=previous.get(id))path.unshift(id);
  return {order:queue,path,edges};
}
