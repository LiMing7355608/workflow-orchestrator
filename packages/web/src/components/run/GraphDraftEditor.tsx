import { useEffect, useMemo, useRef, useState } from 'react';
import { Background, BaseEdge, Controls, MarkerType, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type Edge, type EdgeProps, type XYPosition } from '@xyflow/react';
import { Button } from '../ui/Button';
import { HttpOperationError } from '../../lib/api';
import { canEditTask,humanError,intentKey,listLines,readSupervisor,sendSupervisor } from '../../lib/run-supervisor';
import { displayNodeStatus,nodeStatusMeta } from '../../lib/workflow-meta';
import type { WorkflowNode,WorkflowRunDetail } from '../../types/workflow';
import { GraphNodeControl,ImpactList,useControlPreview } from './GraphNodeControl';
import { WorkflowNodeCard,NODE_WIDTH,NODE_HEIGHT,type WorkflowFlowNode } from './WorkflowNodeCard';
import { autoLayout,change,deleteTask,draftChanges,draftLinks,grantsFor,makeDraft,newNode,plug,reachable,redo,undo,unplug,updateTask,type CanvasDraft,type History,type Link } from './canvas-draft';
import { dependencyCurve, type CurveLane } from './workflow-edge-geometry';
import { localChannels } from './workflow-readable-links';
import './canvas-editor.css';
type DraftEdge = Edge<{ lane?: CurveLane }, 'draftDependency'>;
function DraftDependency({id,sourceX,sourceY,targetX,targetY,data,style,markerEnd,interactionWidth}:EdgeProps<DraftEdge>) {
  return <BaseEdge id={id} path={dependencyCurve(sourceX,sourceY,targetX,targetY,data?.lane,NODE_WIDTH)}
    style={style} markerEnd={markerEnd} interactionWidth={interactionWidth}/>;
}
const edgeTypes={draftDependency:DraftDependency};
const types={workflow:WorkflowNodeCard};
type Props={run:WorkflowRunDetail;onChanged?:()=>void;onExit:()=>void};
export function GraphDraftEditor(props:Props){return <ReactFlowProvider><Editor {...props}/></ReactFlowProvider>;}
const linkKey=(e:Link)=>JSON.stringify([e.source,e.target]);
function Lines({label,value,onChange}:{label:string;value:string[];onChange:(lines:string[])=>void}){
  const joined=value.join('\n');
  const [raw,setRaw]=useState(joined);const editing=useRef(false);
  useEffect(()=>{if(!editing.current)setRaw(joined);},[joined]);
  return <label>{label}<textarea rows={2} value={raw} onFocus={()=>{editing.current=true;}} onChange={e=>{setRaw(e.target.value);onChange(listLines(e.target.value));}} onBlur={()=>{editing.current=false;setRaw(joined);}}/></label>;
}
function Editor({run,onChanged,onExit}:Props) {
  const [base]=useState(()=>makeDraft(run));
  const [history,setHistory]=useState<History>(()=>({past:[],now:base,future:[]}));
  const d=history.now;
  const [version,setVersion]=useState(run.graphVersion);
  const [selection,select]=useState<string>();
  const [edge,setEdge]=useState<Link>();
  const [edgeFrom,from]=useState(''),[edgeTo,to]=useState('');
  const [deleteId,askDelete]=useState('');
  const [reason,setReason]=useState(''), [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false),[conflict,setConflict]=useState(false),[committed,setCommitted]=useState(false);
  const [drag,setDrag]=useState<Record<string,XYPosition>>({});
  const [resetFor,setResetFor]=useState('');
  const resetPreview=useControlPreview(run,resetFor?[resetFor]:[],'self',!!resetFor);
  const [held,setHeld]=useState<string[]>([]);
  const lock=useRef(false), key=useRef<ReturnType<typeof intentKey>|null>(null);
  const owner=useRef('画布编辑暂缓 / '+crypto.randomUUID());
  const owned=useRef(new Set<string>());
  const {fitView,screenToFlowPosition}=useReactFlow();const stage=useRef<HTMLDivElement>(null);
  const edits=draftChanges(base,d);
  const dirty=edits.operations.length>0||Object.keys(edits.positions).length>0;
  const stale=conflict||(run.graphVersion!==undefined&&version!==undefined&&run.graphVersion>version);
  const live=new Map(run.nodes.map(n=>[n.id,n]));
  const selected=d.nodes.find(n=>n.id===selection);
  const mutable=(id:string)=>!base.nodes.some(n=>n.id===id)||!!live.get(id)&&canEditTask(live.get(id)!);
  const disabled=busy||committed;
  const patch=(next:CanvasDraft)=>{if(!disabled){setHistory(h=>change(h,next));setNotice('');}};
  const seeAll=()=>requestAnimationFrame(()=>void fitView({padding:.17,maxZoom:1}));
  function pick(id:string){select(id);setEdge(undefined);askDelete('');setResetFor('');}
  function pickEdge(e:Link){select(undefined);setEdge(e);from(e.source);to(e.target);askDelete('');}
  function modify(p:Partial<WorkflowNode>){if(selected&&mutable(selected.id))patch(updateTask(d,selected.id,p));}
  function connect(e:Connection|Link,replace?:Link){
    if(!e.source||!e.target||disabled)return;
    if(!mutable(e.target)||replace&&!mutable(replace.target)){setNotice('已经开工的依赖目标不能悄悄改线。先在节点管理中停止或重置该节点。');return;}
    try{patch(plug(d,e,replace));pickEdge(e);}catch(err){setNotice(humanError(err));}
  }
  function removeEdge(e:Link){if(!mutable(e.target)){setNotice('需要先重置依赖目标。');return;}patch(unplug(d,e));setEdge(undefined);}
  function add(copy?:WorkflowNode,type:'implement'|'review'='implement'){
    const n=newNode(d,run,copy,type);
    const bounds=stage.current?.getBoundingClientRect();
    const at=copy?d.positions[copy.id]:bounds?screenToFlowPosition({x:bounds.left+bounds.width*.38,y:bounds.top+bounds.height*.38}):{x:0,y:0};
    let pos={x:Math.round((at?.x??0)+(copy?45:0)),y:Math.round((at?.y??0)+(copy?48:0))};
    const existing=Object.values(d.positions);
    for(let i=0;i<=existing.length&&existing.some(p=>Math.abs(p.x-pos.x)<NODE_WIDTH+16&&Math.abs(p.y-pos.y)<NODE_HEIGHT+16);i++)pos={...pos,x:pos.x+NODE_WIDTH+36};
    patch({...d,nodes:[...d.nodes,n],positions:{...d.positions,[n.id]:pos}});pick(n.id);seeAll();
  }
  function confirmDelete(id:string){
    if(!mutable(id)||d.nodes.some(n=>n.dependsOn.includes(id)&&!mutable(n.id))){setNotice('删除会改动已开工节点或其前置依赖。请先显式重置受影响节点。');return;}
    patch(deleteTask(d,id));select(undefined);askDelete('');
  }
  function err(e:unknown){if(e instanceof HttpOperationError&&e.status===409)setConflict(true);setNotice(humanError(e));onChanged?.();}
  async function withLock(fn:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);try{await fn();}catch(e){err(e);}finally{setBusy(false);lock.current=false;}}
  async function acquire(id:string){
    if(stale||version===undefined)return;
    const s=await readSupervisor(run.id);if(s.graphVersion!==version){setConflict(true);return;}
    if(s.holds.some(h=>h.nodeId===id)){setNotice('该节点已有暂缓，未覆盖；它不会由本次编辑解除。');return;}
    const result=await sendSupervisor(run.id,crypto.randomUUID(),version,{kind:'hold',nodeIds:[id],reason:owner.current});
    owned.current.add(id);setHeld([...owned.current]);setVersion(result.graphVersion);onChanged?.();
  }
  async function releaseOwned(){
    for(const id of [...owned.current]){
      const s=await readSupervisor(run.id);
      if(s.holds.some(h=>h.nodeId===id&&h.reason===owner.current)){
        await sendSupervisor(run.id,crypto.randomUUID(),s.graphVersion,{kind:'release',nodeIds:[id],expectedHoldReason:owner.current,reason:'结束本次画布编辑'});
      }
      owned.current.delete(id);setHeld([...owned.current]);
    }
  }
  function exit(){void withLock(async()=>{await releaseOwned();onChanged?.();onExit();});}
  async function save(){
    if(stale||version===undefined||!dirty||!reason.trim()||disabled)return;
    if(d.nodes.some(n=>!n.title.trim()||!n.id.trim()||!n.agentId&&['implement','review'].includes(n.type))){setNotice('请先填写每个任务的标题和执行者。');return;}
    const command={kind:'amend' as const,reason:reason.trim(),operations:edits.operations,...(Object.keys(edits.positions).length?{positions:edits.positions}:{}) ,preserveHolds:true};
    const request=intentKey(key.current,[run.id,version,command]);key.current=request;
    const receipt=await sendSupervisor(run.id,request.id,version,command);
    setVersion(receipt.graphVersion);setCommitted(true);setNotice('已保存图 v'+receipt.graphVersion);
    await releaseOwned();onChanged?.();onExit();
  }
  useEffect(()=>{
    const pending=owned.current,why=owner.current;
    return ()=>{ // An editor closed by navigation must never remove a hold placed by another actor.
      void (async()=>{for(const id of [...pending]){
        try{const s=await readSupervisor(run.id);if(s.holds.some(h=>h.nodeId===id&&h.reason===why))
          await sendSupervisor(run.id,crypto.randomUUID(),s.graphVersion,{kind:'release',nodeIds:[id],expectedHoldReason:why,reason:'已离开画布编辑'});}catch{/* Leave a visible hold on conflict, never force-release. */}
      }})();
    };
  },[run.id]);
  const links=useMemo(()=>draftLinks(d.nodes).map(e=>({...e,id:linkKey(e)})),[d.nodes]);
  const rest=useMemo(()=>new Map(Object.entries(base.positions)),[base]);
  const lanes=useMemo(()=>localChannels(links,new Map(Object.entries({...d.positions,...drag})),NODE_WIDTH,NODE_HEIGHT,null,NODE_HEIGHT,rest),[links,d.positions,drag,rest]);
  const nodes:WorkflowFlowNode[]=d.nodes.map(n=>{
    const l=live.get(n.id);const display=l?{...l,...n,status:l.status,interruptedAt:l.interruptedAt}:n;
    return {id:n.id,type:'workflow',position:drag[n.id]??d.positions[n.id]??{x:0,y:0},width:NODE_WIDTH,height:NODE_HEIGHT,
      selected:n.id===selection,data:{node:display,grants:run.modelGrants,compact:false,expanded:false,onToggle:pick,onInspect:pick},ariaLabel:n.title+' · '+nodeStatusMeta[displayNodeStatus(display)].label};
  });
  const edges:DraftEdge[]=links.map(e=>({...e,selected:!!edge&&linkKey(edge)===e.id,interactionWidth:24,type:'draftDependency',data:{lane:lanes.get(e.id)},markerEnd:{type:MarkerType.ArrowClosed}}));
  const hasEdge=edge&&links.some(e=>linkKey(e)===linkKey(edge));
  const current=selected&&live.get(selected.id);
  return <section className="workflow-canvas canvas-editor" aria-label="任务图编辑器">
    <header><div><strong>编辑任务图</strong><span className="ml-2 text-muted">图 v{version??'？'} · {dirty?'有未保存的修改':'草稿'} · 其他节点继续执行</span></div>
      <nav aria-label="草稿操作"><Button variant="secondary" size="sm" disabled={disabled} onClick={()=>add()}>新增节点</Button>
        <Button variant="ghost" size="sm" disabled={disabled} onClick={()=>add(undefined,'review')}>新增审查</Button>
        <Button size="sm" variant="ghost" disabled={disabled||!history.past.length} onClick={()=>setHistory(undo)}>撤销</Button>
        <Button size="sm" variant="ghost" disabled={disabled||!history.future.length} onClick={()=>setHistory(redo)}>重做</Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={()=>{patch({...d,positions:autoLayout(d.nodes)});seeAll();}}>自动布局</Button>
        <Button size="sm" variant="ghost" onClick={seeAll}>适应视图</Button></nav></header>
    {stale&&<p className="editor-warning" role="alert">图版本已变化；本地草稿仍在，不能覆盖服务器。核对修改后取消，重新进入编辑。</p>}
    {notice&&<p className="editor-warning" role="status">{notice}</p>}
    <div className="editor-body"><div ref={stage} className="editor-stage">
      <ReactFlow<WorkflowFlowNode,DraftEdge> nodes={nodes} edges={edges} edgeTypes={edgeTypes} nodeTypes={types} fitView fitViewOptions={{maxZoom:1,padding:.17}} minZoom={.1} maxZoom={2}
        nodesDraggable={!disabled} nodesConnectable={!disabled} edgesReconnectable={!disabled} deleteKeyCode={null} proOptions={{hideAttribution:true}}
        onNodesChange={changes=>{const moved=changes.filter(c=>c.type==='position'&&c.position&&c.dragging===true);if(moved.length)setDrag(old=>{const next={...old};for(const c of moved)if(c.type==='position'&&c.position)next[c.id]=c.position;return next;});}}
        onNodeDragStop={(_,n)=>{setDrag({});patch({...d,positions:{...d.positions,[n.id]:n.position}});}}
        onNodeClick={(_,n)=>pick(n.id)} onNodeDoubleClick={(_,n)=>pick(n.id)} onNodeContextMenu={(e,n)=>{e.preventDefault();pick(n.id);}}
        onPaneClick={()=>{select(undefined);setEdge(undefined);askDelete('');}}
        onEdgeClick={(_,e)=>pickEdge(e)} onEdgeContextMenu={(event,e)=>{event.preventDefault();pickEdge(e);}}
        onConnect={e=>connect(e)} onReconnect={(old,next)=>connect(next,old)}>
        <Background gap={24} size={1}/><Controls showInteractive={false}/>
      </ReactFlow></div>
      <aside className="editor-aside" aria-label="画布属性">
        {selected?<><h3>{selected.title||'未命名任务'}</h3><small>{selected.id} · {current?nodeStatusMeta[displayNodeStatus(current)].label:'尚未保存'}</small>
          {current&&!mutable(selected.id)&&<p className="editor-warning">已开工或已有执行记录，不能直接改任务。请先停止在途执行，再按需重置。</p>}
          <fieldset disabled={disabled||!mutable(selected.id)}>
          <label>任务标题<input value={selected.title} onChange={e=>modify({title:e.target.value})}/></label>
          <label>任务说明<textarea value={selected.description} onChange={e=>modify({description:e.target.value})}/></label>
          {(selected.type==='implement'||selected.type==='review')&&<label>执行者与模型<select value={selected.modelSlot??selected.agentId??''} onChange={e=>{const g=grantsFor(run,selected.type).find(g=>(g.modelSlot??g.agentId)===e.target.value);if(g)modify({agentId:g.agentId,agent:g.agentId,modelSlot:g.modelSlot});}}>
            <option value="">选择已授权接入</option>{grantsFor(run,selected.type).map(g=><option key={g.modelSlot??g.agentId} value={g.modelSlot??g.agentId}>{g.label}</option>)}</select></label>}
          <Lines key={selected.id+'f'} label="写入文件（每行一个）" value={selected.files} onChange={files=>modify({files})}/>
          <Lines key={selected.id+'d'} label="交付文件（每行一个）" value={(selected.deliverables??[]).map(v=>v.path)} onChange={paths=>modify({deliverables:paths.map(path=>selected.deliverables?.find(v=>v.path===path)??{path})})}/>
          <Lines key={selected.id+'a'} label="验收标准（每行一项）" value={selected.acceptance??[]} onChange={acceptance=>modify({acceptance})}/>
          <label>尝试次数上限<input type="number" min={1} max={10} value={selected.maxAttempts??3} onChange={e=>{const v=e.target.valueAsNumber;if(Number.isInteger(v)&&v>=1&&v<=10)modify({maxAttempts:v});}}/></label>
          <details><summary>前置依赖（{selected.dependsOn.length}）</summary>{d.nodes.filter(n=>n.id!==selected.id).map(n=><label className="editor-check" key={n.id}><input type="checkbox" checked={selected.dependsOn.includes(n.id)} onChange={e=>{const l={source:n.id,target:selected.id};if(e.target.checked){try{patch(plug(d,l));}catch(err){setNotice(humanError(err));}}else patch(unplug(d,l));}}/>{n.title}</label>)}</details>
          </fieldset>
          <div className="editor-actions"><Button variant="secondary" size="sm" disabled={disabled||!['implement','review'].includes(selected.type)} onClick={()=>add(selected)}>复制节点</Button>
          <Button variant="ghost" size="sm" disabled={disabled||!mutable(selected.id)} onClick={()=>askDelete(selected.id)}>删除节点…</Button></div>
          {deleteId===selected.id&&<div className="editor-warning"><p>将删除「{selected.title}」，移除 {links.filter(e=>e.source===selected.id||e.target===selected.id).length} 条依赖。下游任务保留：{reachable(d.nodes,selected.id).join('、')||'无'}。</p>
            <p>相关依赖：{links.filter(e=>e.source===selected.id||e.target===selected.id).map(e=>e.source+' → '+e.target).join('、')||'无'}。</p>
            <p>声明交付物：{selected.deliverables?.map(f=>f.path).join('、')||'无'}。已知产物：{current?.publishedCommit??current?.delivery?.revision??current?.recovery?.revision??'无'}。历史执行和审批记录不会被擦除。</p>
            <p>下游审查与审批：{d.nodes.filter(n=>(n.type==='review'||n.type==='approval')&&reachable(d.nodes,selected.id).includes(n.id)).map(n=>n.title+(n.status==='waiting_approval'?'（当前待审批）':'')).join('、')||'无'}；涉及已启动或归档任务的结构改动会被拒绝。</p>
            <Button size="sm" variant="secondary" onClick={()=>confirmDelete(selected.id)}>确认从草稿删除</Button></div>}
          {current&&!mutable(selected.id)&&current.status!=='running'&&<div><Button size="sm" variant="secondary" disabled={disabled||stale} onClick={()=>setResetFor(current.id)}>重置并暂缓后编辑…</Button>
          {resetFor===current.id&&<div className="editor-warning">{resetPreview?.data?<ImpactList run={run} preview={resetPreview.data}/>:<p>{resetPreview?.error??'正在读取影响预览…'}</p>}
            <Button size="sm" disabled={disabled||stale||!!current.controlHold||version===undefined||!resetPreview?.data||!!resetPreview.data.runningNodeIds.length} onClick={()=>void withLock(async()=>{
              const result=await sendSupervisor(run.id,crypto.randomUUID(),version!,{kind:'reset_node',scope:'self',nodeId:current.id,reason:owner.current,holdAfter:true,previewToken:resetPreview!.data!.previewToken},run.nodeTokens?.[current.id]);
              owned.current.add(current.id);setHeld([...owned.current]);setVersion(result.graphVersion);setResetFor('');setNotice('已显式重置且暂缓；取消草稿只会解除暂缓，不会撤销已记录的重置。');onChanged?.();
            })}>确认立即重置并暂缓</Button><p>重置立即生效，不会随草稿取消。保留下游任务状态，受影响的证据需重验。</p></div>}</div>}
          {current&&mutable(selected.id)&&<Button size="sm" variant="ghost" disabled={disabled||stale||held.includes(selected.id)||!!current.controlHold} onClick={()=>void withLock(()=>acquire(selected.id))}>{held.includes(selected.id)?'本次编辑已暂缓':current.controlHold?'已被其他操作暂缓':'编辑期间暂缓此节点'}</Button>}
          {current&&<GraphNodeControl key={current.id} node={current} run={run} onChanged={onChanged}/>}
        </>:<><h3>{hasEdge?'编辑依赖线':'连接任务'}</h3><p>拖动节点调整位置。从下方输出端口拖到另一节点上方输入端口，或在这里选择端点。</p>
          {hasEdge&&<p>当前依赖：{edge.source} → {edge.target}</p>}
          <fieldset disabled={disabled}>{(['source','target'] as const).map(k=><label key={k}>{k==='source'?'前置节点（输出）':'后续节点（输入）'}<select value={k==='source'?edgeFrom:edgeTo} onChange={e=>(k==='source'?from:to)(e.target.value)}><option value="">选择节点</option>{d.nodes.map(n=><option key={n.id} value={n.id}>{n.title} · {n.id}</option>)}</select></label>)}
            <div className="editor-actions"><Button size="sm" disabled={!edgeFrom||!edgeTo} onClick={()=>connect({source:edgeFrom,target:edgeTo},hasEdge?edge:undefined)}>{hasEdge?'更改依赖端点':'添加依赖线'}</Button>
            {hasEdge&&<Button size="sm" variant="ghost" onClick={()=>removeEdge(edge)}>删除依赖线</Button>}</div></fieldset>
          <details><summary>选择已有依赖（{links.length}）</summary>{links.map(e=><button className="editor-link" key={linkKey(e)} onClick={()=>pickEdge(e)}>{e.source} → {e.target}</button>)}</details>
          <details><summary>选择节点（{d.nodes.length}）</summary>{d.nodes.map(n=><button key={n.id} className="editor-link" onClick={()=>pick(n.id)}>{n.title}</button>)}</details>
        </>}
      </aside></div>
    <footer><label className="editor-reason">变更理由<input value={reason} placeholder="说明为什么修改任务图" disabled={disabled} onChange={e=>setReason(e.target.value)}/></label>
      <Button size="sm" variant="ghost" disabled={busy} onClick={exit}>{committed?'结束编辑':'取消编辑'}</Button>
      <Button size="sm" disabled={disabled||!dirty||!reason.trim()||stale||version===undefined} onClick={()=>void withLock(save)}>保存改图</Button></footer>
  </section>;
}
