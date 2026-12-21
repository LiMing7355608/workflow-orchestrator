import { describe,it,expect } from 'vitest';
import {makeDraft,plug,unplug,newNode,draftChanges,change,redo,undo,deleteTask,updateTask,reachable} from '../src/components/run/canvas-draft';
import type {WorkflowNode,WorkflowRunDetail} from '../src/types/workflow';
const node=(id:string,dependsOn:string[]=[]):WorkflowNode=>({id,title:id,type:'implement',dependsOn,agent:'OpenCode',agentId:'opencode',modelSlot:'I1',status:'ready',attempts:0,description:'',files:[]});
const run={nodes:[node('a'),node('b',['a']),node('c')],edges:[]} as unknown as WorkflowRunDetail;
describe('canvas draft',()=>{
  it('isolates drafts and SSE facts, preserves stored coordinates',()=>{
    const a={...node('a'),position:{x:-72,y:482}};const r={...run,nodes:[a]};const d=makeDraft(r);
    a.title='SSE';expect(d.nodes[0]!.title).toBe('a');expect(d.positions.a).toEqual({x:-72,y:482});
    expect(draftChanges(d,{...d,positions:{a:{x:1,y:2}}})).toEqual({operations:[],positions:{a:{x:1,y:2}}});
  });
  it('rejects self, duplicate, loop and missing connections without deleting replaced edge',()=>{
    const d=makeDraft(run);
    for(const [source,target] of [['a','a'],['a','b'],['b','a'],['no','a']])expect(()=>plug(d,{source:source!,target:target!})).toThrow();
    expect(()=>plug(d,{source:'b',target:'b'},{source:'a',target:'b'})).toThrow();expect(d.nodes[1]!.dependsOn).toEqual(['a']);
  });
  it('reconnects either endpoint atomically, serializes one dependency field per target',()=>{
    const d=makeDraft(run),e=plug(d,{source:'a',target:'c'},{source:'a',target:'b'});
    expect(draftChanges(d,e).operations).toEqual([{kind:'update',nodeId:'b',patch:{dependsOn:[]}},{kind:'update',nodeId:'c',patch:{dependsOn:['a']}}]);
    expect(unplug(e,{source:'a',target:'c'}).nodes[2]!.dependsOn).toEqual([]);
  });
  it('copies spec without attempts or delivery and emits atomic add/remove/update batch',()=>{
    const d=makeDraft(run);const copy=newNode(d,run,{...d.nodes[0]!,status:'completed',attempts:4,publishedCommit:'old'});
    expect(copy.attempts).toBe(0);expect(copy.publishedCommit).toBeUndefined();const next=deleteTask({...d,nodes:[...d.nodes,copy]},'a');
    expect(draftChanges(d,next).operations.map(v=>v.kind)).toEqual(['update','add','remove']);expect(reachable(d.nodes,'a')).toEqual(['b']);
  });
  it('undo/redo reverses one structural change and a fresh edit invalidates redo',()=>{
    const d=makeDraft(run);const h=change({now:d,past:[],future:[]},updateTask(d,'a',{title:'new'}));expect(redo(undo(h)).now.nodes[0]!.title).toBe('new');
    expect(change(undo(h),deleteTask(d,'c')).future).toEqual([]);
  });
});
