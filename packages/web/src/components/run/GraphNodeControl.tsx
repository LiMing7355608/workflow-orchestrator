import { useEffect, useRef, useState } from 'react';
import { stopNode } from '../../lib/api';
import { humanError,intentKey,previewControlImpact,sendSupervisor,type ControlImpact,type ResetScope,type SupervisorCommand } from '../../lib/run-supervisor';
import { displayNodeStatus,nodeStatusMeta } from '../../lib/workflow-meta';
import type { WorkflowNode,WorkflowRunDetail } from '../../types/workflow';
import { Button } from '../ui/Button';
import { grantsFor } from './canvas-draft';

export const nodeActionNames={completed:'标为已完成',incomplete:'标为未完成',failed:'标为失败',hold:'暂缓派发',release:'解除暂缓',skipped:'跳过节点',retry_node:'重新执行',reset_node:'重置节点',reassign_node:'更换执行者'} as const;
type Action=keyof typeof nodeActionNames;
const field='w-full rounded-md border border-line bg-surface px-2 py-1.5 text-xs text-ink';

export function useControlPreview(run:WorkflowRunDetail,nodeIds:string[],scope:ResetScope,enabled:boolean,refresh=0,approval?:{approvalNodeId:string;requestReReview:boolean}) {
  const key=enabled?JSON.stringify([run.id,nodeIds,scope,run.graphVersion,approval,refresh]):'';
  const [state,setState]=useState<{key:string;data?:ControlImpact;error?:string}>();
  useEffect(()=>{
    let alive=true;
    if(key&&run.graphVersion!==undefined&&nodeIds.length)void previewControlImpact(run.id,nodeIds,scope,run.graphVersion,approval)
      .then(data=>{if(alive)setState({key,data});},err=>{if(alive)setState({key,error:humanError(err)});});
    return ()=>{alive=false;};
  },[key]); // key binds the response to exactly the displayed targets, scope and version.
  return state?.key===key?state:undefined;
}
export function ImpactList({preview,run}:{preview:ControlImpact;run:WorkflowRunDetail}){
  const labels=(ids:string[])=>ids.map(id=>run.nodes.find(n=>n.id===id)?.title??id).join('、')||'无';
  return <dl aria-label="影响预览" className="my-2 space-y-1 rounded-lg border border-line bg-subtle p-2 text-xs">
    {([['将重置',preview.resetNodeIds],['保留任务状态',preview.retainedNodeIds],['需重新验证的证据',preview.staleEvidence],['受影响审批',preview.affectedApprovals],['必须先停止的执行',preview.runningNodeIds]] as const).map(([label,ids])=><div key={label}><dt className="inline font-semibold">{label}：</dt><dd className="inline break-words">{labels(ids)}</dd></div>)}
    {preview.extraReview&&<div><dt className="inline font-semibold">新增复审：</dt><dd className="inline">{preview.extraReview}</dd></div>}
  </dl>;
}
export function NodeControlFacts({node}:{node:WorkflowNode}){
  const m=node.completion, mode=m?({manual_user:'用户手动',manual_pm:'PM 手动',skipped:'已跳过',agent:'Agent 执行'}[m.mode]):null;
  return <div className="space-y-1 text-xs text-muted" aria-label="任务状态与交付证据">
    <p>任务状态：{nodeStatusMeta[displayNodeStatus(node)].label}{node.controlHold?' · 已暂缓：'+node.controlHold:''}</p>
    <p>执行：{node.status==='running'?'正在执行':node.interruptedAt?'已停止':node.dispatch||node.startedAt?'有执行记录':'无当前执行记录'} · 尝试 {node.attempts} 次</p>
    {node.lastControl&&<p>最近操作：{node.lastControl.actor==='user'?'用户':'PM'} · {new Date(node.lastControl.at).toLocaleString()} · {node.lastControl.reason}</p>}
    {m&&<p>完成方式：{mode} · {m.actor==='user'?'用户':m.actor==='pm'?'PM':'Agent'} · <time dateTime={m.at}>{new Date(m.at).toLocaleString()}</time> · {m.reason}</p>}
    <p>交付证据：{node.evidenceStale?'已过期，需重新验证':({passed:'已验证',failed:'验证失败',stale:'已过期',unverified:'未验证'} as const)[node.deliveryEvidence??'unverified']}{node.gateBlock?' · 交付阻塞：'+node.gateBlock:''}</p>
    {node.evidenceStale&&<p>过期原因：{node.evidenceStale.reason}（{node.evidenceStale.nodeIds.join('、')}）</p>}
  </div>;
}
export function GraphNodeControl({run,node,onChanged,expanded=false,initialAction='completed'}:{run:WorkflowRunDetail;node:WorkflowNode;onChanged?:()=>void;expanded?:boolean;initialAction?:Action}){
  const [open,setOpen]=useState(expanded);
  const [action,setAction]=useState<Action>(initialAction);
  const observed={version:run.graphVersion,token:run.nodeTokens?.[node.id]};
  const [pinned,setPinned]=useState(observed);
  const stale=pinned.version!==observed.version||pinned.token!==observed.token;
  const [reason,setReason]=useState('');
  const [scope,setScope]=useState<ResetScope>('self');
  const [grant,setGrant]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false),intent=useRef<ReturnType<typeof intentKey>|null>(null);
  const [refresh,setRefresh]=useState(0);
  const needsImpact=action==='reset_node'||action==='retry_node';
  const preview=useControlPreview(run,[node.id],scope,open&&needsImpact,refresh);
  const grants=grantsFor(run,node.type);
  const bound=grants.find(g=>(g.modelSlot??g.agentId)===grant);
  const protectedGate=node.type==='review'||node.type==='approval'||node.action==='merge';
  const active=node.status==='running';
  const cannotSubmit = stale||run.graphVersion===undefined||!reason.trim()||busy||active||needsImpact&&(!preview?.data||!!preview.data.runningNodeIds.length)||
    action==='reassign_node'&&!bound||protectedGate&&(['completed','incomplete','failed','skipped'] as string[]).includes(action);
  async function submit(){
    if(cannotSubmit||lock.current)return;
    const why=reason.trim(),id=node.id;
    const command:SupervisorCommand=action==='hold'||action==='release'?{kind:action,nodeIds:[id],reason:why}:
      action==='retry_node'||action==='reset_node'?{kind:action,nodeId:id,scope,reason:why,previewToken:preview!.data!.previewToken}:
      action==='reassign_node'?{kind:action,nodeId:id,agentId:bound!.agentId,modelSlot:bound!.modelSlot,reason:why}:
      {kind:'set_node_status',nodeId:id,status:action,reason:why};
    const token='nodeId' in command?pinned.token:undefined;
    const key=intentKey(intent.current,[run.id,pinned.version,token,command]);intent.current=key;
    lock.current=true;setBusy(true);setNotice('');
    try{const receipt=await sendSupervisor(run.id,key.id,pinned.version!,command,token);setNotice('服务端已记录：'+nodeActionNames[action]+' · 图 v'+receipt.graphVersion);setReason('');onChanged?.();}
    catch(e){setNotice(humanError(e));setRefresh(v=>v+1);onChanged?.();}finally{setBusy(false);lock.current=false;}
  }
  return <section className="rounded-lg border border-line bg-surface p-2.5" aria-label="节点管理">
    <Button size="sm" variant="secondary" aria-expanded={open} onClick={()=>{if(!open)setPinned(observed);setOpen(v=>!v);}}>节点管理</Button>
    {open&&<div className="mt-2 space-y-2">
      <NodeControlFacts node={node}/>
      {stale&&<p role="status" className="text-xs text-warning">执行尝试或图版本已经变化。<Button size="sm" variant="ghost" onClick={()=>{setPinned(observed);setRefresh(v=>v+1);}}>核对并使用当前状态</Button></p>}
      <label className="block text-xs">操作<select className={field} value={action} onChange={e=>{setAction(e.target.value as Action);setScope('self');setNotice('');}}>{Object.entries(nodeActionNames).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      {needsImpact&&<><label className="block text-xs">重置范围<select className={field} value={scope} onChange={e=>setScope(e.target.value as ResetScope)}><option value="self">仅此节点（保留下游任务状态）</option><option value="downstream">包含依赖它的下游</option></select></label>
        {preview?.data?<ImpactList preview={preview.data} run={run}/>:<p role="status" className="text-xs">{preview?.error??'正在读取服务端影响预览…'}</p>}</>}
      {action==='reassign_node'&&<label className="block text-xs">新执行者与模型<select className={field} value={grant} onChange={e=>setGrant(e.target.value)}><option value="">选择已授权执行者</option>{grants.map(g=><option key={g.modelSlot??g.agentId} value={g.modelSlot??g.agentId}>{g.label}</option>)}</select></label>}
      {(action==='completed'||action==='skipped')&&<p className="text-xs text-muted">{protectedGate?'审查、人工审批和发布门必须走各自的流程。':'只改变任务调度状态，不会生成执行记录、产物、提交或审批。'}</p>}
      {active&&<div className="text-xs text-warning">此节点仍在执行。操作不会隐式停止进程。
        <Button variant="secondary" size="sm" disabled={busy} onClick={async()=>{if(lock.current)return;lock.current=true;setBusy(true);try{const ok=await stopNode(run.id,node.id);setNotice(ok?'已请求停止，等待节点退出后再操作。':'未收到停止回执。');onChanged?.();}finally{lock.current=false;setBusy(false);}}}>明确停止当前执行</Button></div>}
      {run.graphVersion===undefined&&<p role="alert" className="text-xs text-warning">未取得图版本；不能修改。</p>}
      <label className="block text-xs">操作理由<input className={field} value={reason} onChange={e=>setReason(e.target.value)} maxLength={500}/></label>
      <Button size="sm" disabled={cannotSubmit} onClick={()=>void submit()}>确认{nodeActionNames[action]}</Button>
      {notice&&<p role="status" className="text-xs">{notice}</p>}
    </div>}
  </section>;
}
