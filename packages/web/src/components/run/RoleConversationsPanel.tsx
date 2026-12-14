import { useRef, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AgentAvatar, agentTone } from '../agents/AgentIdentity';
import { X } from 'lucide-react';
import { fetchRoleMessages } from '../../lib/api';
import { useApiResource, useLiveRefresh } from '../../lib/use-api';
import type { RunRole } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { MemberThread } from './MemberChatPanel';
import { ReplyScope } from './AgentReply';

export const roleDirectory=[
  {id:'product',title:'产品经理'},
  {id:'engineering',title:'工程师'},
  {id:'review',title:'审查员'},
] as const;
interface Props {run:WorkflowRunDetail;initialRole?:RunRole|'engineer'|'reviewer';onClose:()=>void;onRunChanged?:()=>void}
export function RoleConversationsPanel(props:Props){
  return createPortal(<RoleDirectory key={props.run.id} {...props}/>,document.body);
}
function RoleDirectory({run,initialRole,onClose,onRunChanged}:Props){
  const [selected,select]=useState<RunRole>(initialRole==='engineer'?'engineering':initialRole==='reviewer'?'review':initialRole??'product');
  const dialog=useRef<HTMLDialogElement>(null);
  const [drafts]=useState(()=>new Map<string,string>());
  useEffect(()=>{const d=dialog.current;if(!d)return;const old=document.activeElement;d.showModal();return()=>{d.close();if(old instanceof HTMLElement&&old.isConnected)old.focus();};},[]);
  const directory=useApiResource(async()=>Object.fromEntries(await Promise.all(roleDirectory.map(async role=>{
    const view=await fetchRoleMessages(run.id,role.id,true);
    return [role.id,view?{agent:view.agent,pending:view.pending,available:view.available}:null] as const;
  }))),null);
  useLiveRefresh(directory.source==='live',directory.reload,{runId:run.id,accepts:({raw})=>raw?.type==='role.message'||raw?.type==='dag.amended'||raw?.type==='run.frozen'});
  const role=roleDirectory.find(r=>r.id===selected)!, assigned=directory.data?.[selected], agent=assigned?.agent;
  return <dialog ref={dialog} aria-label="项目角色对话" data-role-conversations={selected} onCancel={e=>{e.preventDefault();onClose();}}
    className="m-auto h-[min(84dvh,760px)] w-[min(95vw,860px)] max-w-none overflow-hidden rounded-2xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/30">
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-3 border-b border-line px-5 py-3"><div className="min-w-0 flex-1"><h2 className="font-semibold">项目角色对话</h2><p className="truncate text-xs text-muted">{run.title} · 仅本次运行</p></div>
      <button type="button" aria-label="关闭角色对话" onClick={onClose} className="rounded-full p-2 hover:bg-subtle"><X className="size-4"/></button></header>
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
      <nav aria-label="角色目录" className="flex min-w-0 shrink-0 gap-1 border-b border-line p-2 sm:w-44 sm:flex-col sm:border-b-0 sm:border-r">
        {roleDirectory.map(r=>{const v=directory.data?.[r.id];return <button type="button" key={r.id} data-chat-role={r.id} aria-pressed={selected===r.id} onClick={()=>select(r.id)}
          className={'min-w-0 flex-1 rounded-xl px-3 py-2 text-left sm:flex-none '+(selected===r.id?'bg-accent-soft text-accent':'hover:bg-subtle')}><span className="flex min-w-0 items-center gap-1.5">{v?.agent&&<AgentAvatar agentId={v.agent.id} label={v.agent.label} className="size-5 shrink-0"/>}<strong className="truncate text-sm">{r.title}</strong></span><span className="block truncate text-xs text-muted">{v?.agent?.label??(v?'未配置':directory.loading?'读取中':'未能读取')}</span>
          {v?.agent&&<span className="text-[11px] text-muted">{v.pending?'正在回复':v.available?'可对话':'不可发送'}</span>}</button>})}</nav>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col"><div data-agent-tone={agentTone(agent?.id)} className="agent-brand-surface chat-identity-header flex items-center gap-3 border-b border-line px-5 py-3">{agent&&<AgentAvatar agentId={agent.id} label={agent.label} className="size-9 shrink-0"/>}<div className="min-w-0"><h3 className="text-sm font-semibold">{role.title}</h3>{agent&&<p className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted"><span>{agent.label}</span>{agent.model&&<span className="chat-model-chip" title={agent.model}>{agent.model}</span>}</p>}</div></div>
      {agent&&assigned?<ReplyScope run={run}><MemberThread key={role.id+':'+agent.id} drafts={drafts} run={run} member={agent} channel={{kind:'role',id:role.id,title:role.title,available:assigned.available}} onBindingChanged={directory.reload} onRunChanged={()=>{directory.reload();onRunChanged?.();}}/></ReplyScope>
      :<div role="status" className="m-auto p-5 text-center text-sm text-muted">{directory.loading?'正在核对角色绑定…':assigned?'本次运行未给此角色分配 Agent。请在模型设置中配置对应角色，再核对运行配置。':'无法读取此角色的绑定，请检查本地服务。'}<button type="button" className="mx-auto mt-2 block text-accent" onClick={directory.reload}>重新检查</button></div>}</section>
      </div></div></dialog>;
}