import { useState } from 'react';
import type { WorkflowNode, WorkflowRunDetail } from '../../types/workflow';
import { canEditTask, listLines, type AddTask, type GraphOp, type SupervisorCommand } from '../../lib/run-supervisor';
import { grantSlot } from '../../lib/model-grants';
import { Button } from '../ui/Button';

export const control = 'mt-1 w-full rounded-lg border border-line bg-surface px-2.5 py-2 text-sm font-normal text-ink';
export function SupervisorGraphForm({run,extendVersion,disabled,onCommand}:{
  run:WorkflowRunDetail; extendVersion?:string;disabled:boolean;onCommand:(command:SupervisorCommand)=>Promise<boolean>;
}) {
  const editable = run.nodes.filter(canEditTask);
  const [target,setTarget] = useState(extendVersion || !editable.length ? '' : editable[0]!.id);
  const node = extendVersion ? undefined : editable.find(n=>n.id===target);
  const [formEpoch,resetForm] = useState(0);
  return <div className="space-y-3">
    {!extendVersion && <label className="block text-xs font-medium text-ink">要调整的任务
      <select className={control} value={target} onChange={e=>setTarget(e.target.value)}>
        <option value="">新增任务</option>
        {editable.map(n=><option key={n.id} value={n.id}>{n.id} · {n.title}</option>)}
        {target && !node && <option value={target}>已开工，不能编辑</option>}
      </select>
    </label>}
    {target && !node && !extendVersion
      ? <p role="status" className="text-xs text-warning">该任务已开工，不能修改当前尝试。可在节点详情核对产物后决定是否重派。</p>
      : <TaskFieldsForm key={[target,extendVersion,formEpoch].join(':')} run={run} node={node} extendVersion={extendVersion}
          disabled={disabled} onCommand={async c=>{const ok=await onCommand(c);if(ok)resetForm(v=>v+1);return ok;}}/>}
  </div>;
}

function TaskFieldsForm({run,node,extendVersion,disabled,onCommand}:{
  run:WorkflowRunDetail;node?:WorkflowNode;extendVersion?:string;disabled:boolean;onCommand:(command:SupervisorCommand)=>Promise<boolean>;
}) {
  const [id,setId]=useState(node?.id??'');
  const [title,setTitle]=useState(node?.title??'');
  const [description,setDescription]=useState(node?.description??'');
  const [deps,setDeps]=useState<string[]>(node?.dependsOn??[]);
  const [files,setFiles]=useState(node?.files.join('\n')??'');
  const [accept,setAccept]=useState(node?.acceptance?.join('\n')??'');
  const [deliverables,setDeliverables]=useState('');
  const [reason,setReason]=useState('');
  const [successor,setSuccessor]=useState('');
  const [role,setRole]=useState(node?.meetingRoleId??'');
  const [problem,setProblem]=useState('');
  const type=node?.type??'implement';
  const grants=(type==='implement'||type==='review')?run.modelGrants?.[type]:undefined;
  const owners=Array.from(new Set(run.nodes.filter(n=>n.type===type).map(n=>n.agentId).filter((v):v is string=>!!v)));
  const [assignment,setAssignment]=useState(node?.modelSlot??node?.agentId??(grants?.length?'I1':owners[0]??''));
  function submit() {
    setProblem('');
    const grantIndex=grants?.findIndex((_,i)=>grantSlot(type==='review'?'review':'implement',i)===assignment)??-1;
    const agentId=grants?.[grantIndex]?.agentId??assignment;
    if (!title.trim() || !reason.trim() || (!node && (!agentId || !/^[a-z0-9][a-z0-9-]*$/.test(id.trim()) || run.nodes.some(n=>n.id===id.trim())))) {
      setProblem('请填写标题、理由和负责人；新编号必须唯一且只含小写字母、数字或连字符。');return;
    }
    const fields={title:title.trim(),description:description.trim(),dependsOn:deps,files:listLines(files),acceptance:listLines(accept),
      ...(type==='implement'||type==='review'?{agentId, ...(grantIndex>=0?{modelSlot:assignment}:{})}:{}),
      ...(role?{meetingRoleId:role}:{})};
    const newNode:AddTask={...fields,id:id.trim(),type:'implement',deliverables:listLines(deliverables).map(path=>({path}))};
    if(extendVersion) {void onCommand({kind:'extend',deliveryVersion:extendVersion,nodes:[newNode],reason:reason.trim()});return;}
    const ops:GraphOp[]=[];
    if(node){
      // Only send changed fields; preserve historical optional values and granted roles.
      const patch=Object.fromEntries(Object.entries(fields).filter(([k,v])=>JSON.stringify(node[k as keyof WorkflowNode]??(Array.isArray(v)?[]:''))!==JSON.stringify(v)));
      if(!Object.keys(patch).length){setProblem('尚未修改任务字段。');return;}
      ops.push({kind:'update',nodeId:node.id,patch});
    }else{
      ops.push({kind:'add',node:newNode});
      const next=run.nodes.find(n=>n.id===successor);
      if(next)ops.push({kind:'update',nodeId:next.id,patch:{dependsOn:[...next.dependsOn,newNode.id]}});
    }
    void onCommand({kind:'amend',operations:ops,reason:reason.trim()});
  }
  return <form onSubmit={e=>{e.preventDefault();submit();}}>
    <fieldset disabled={disabled} className="grid min-w-0 gap-3 text-xs sm:grid-cols-2">
      {!node && <label>新任务编号<input className={control} required value={id} placeholder="如 verify-document" onChange={e=>setId(e.target.value)}/></label>}
      <label>任务标题<input className={control} required value={title} onChange={e=>setTitle(e.target.value)}/></label>
      {(type==='implement'||type==='review') && <label>执行接入与模型
        <select className={control} value={assignment} onChange={e=>setAssignment(e.target.value)} required>
          {!assignment && <option value="">选择负责人</option>}
          {grants?.length?grants.map((g,i)=><option key={i} value={grantSlot(type==='review'?'review':'implement',i)}>{g.agentId} · {g.model}</option>)
            :owners.map(o=><option key={o}>{o}</option>)}
          {assignment && grants?.length && !grants.some((_,i)=>grantSlot(type==='review'?'review':'implement',i)===assignment) ? <option value={assignment}>{assignment} · 原绑定</option>:null}
        </select>
      </label>}
      {!node && !!run.meetingTeam?.length && <label>会议职责<select className={control} value={role} onChange={e=>setRole(e.target.value)} required>
        <option value="">选择职责</option><option value="general">通用职责</option>{run.meetingTeam.map(r=><option key={r.roleId} value={r.roleId}>{r.name}</option>)}</select></label>}
      <label className="sm:col-span-2">执行要求<textarea className={control} rows={2} value={description} onChange={e=>setDescription(e.target.value)}/></label>
      <details className="sm:col-span-2"><summary className="cursor-pointer">前置依赖（{deps.length}）</summary>
        <div className="mt-2 max-h-32 space-y-1 overflow-auto">{run.nodes.filter(n=>n.id!==node?.id).map(n=><label className="flex items-center gap-2" key={n.id}>
          <input type="checkbox" checked={deps.includes(n.id)} onChange={e=>setDeps(v=>e.target.checked?[...v,n.id]:v.filter(x=>x!==n.id))}/>{n.id} · {n.title}
        </label>)}</div></details>
      {!node && !extendVersion && <label className="sm:col-span-2">在同一次改图中接入后续节点<select className={control} value={successor} onChange={e=>setSuccessor(e.target.value)}>
        <option value="">不指定；由服务端核验交付链</option>{run.nodes.filter(canEditTask).map(n=><option key={n.id} value={n.id}>{n.title}</option>)}
      </select></label>}
      <label>写入范围（每行一个）<textarea rows={2} className={control} value={files} onChange={e=>setFiles(e.target.value)}/></label>
      <label>验收要求（每行一项）<textarea rows={2} className={control} value={accept} onChange={e=>setAccept(e.target.value)}/></label>
      {!node&&<label className="sm:col-span-2">交付文件（每行一个项目相对路径）<textarea rows={2} className={control} value={deliverables} onChange={e=>setDeliverables(e.target.value)}/></label>}
      <label className="sm:col-span-2">变更理由<input required className={control} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      {problem&&<p role="alert" className="text-danger sm:col-span-2">{problem}</p>}
      <Button type="submit" size="sm" className="justify-self-start">{extendVersion?'追加任务并开始新版交付':'提交这批改图'}</Button>
    </fieldset>
  </form>;
}
