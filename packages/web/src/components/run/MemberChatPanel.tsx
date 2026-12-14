import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Send, X } from 'lucide-react';
import { fetchMemberChannels, fetchRoleMessages, HttpOperationError, nodeMessageStatus, submitNodeTurn, submitRoleTurn, stopNodeMessage, stopRoleTurn, type MemberChannel } from '../../lib/api';
import { useLiveRefresh } from '../../lib/use-api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import { chatModelId, chatModelLabel } from '../../lib/chat-presentation';
import { formatClock } from '../../lib/format';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Button } from '../ui/Button';
import { RoundedSelect } from '../ui/RoundedSelect';
import { AgentReply, ReplyScope } from './AgentReply';
import { SessionControls } from './SessionControls';
import type { SessionControlsView } from '../../types/operations';
import { channelKey, chooseMemberChannel, memberDraftKey, memberRows, type MemberMessage, type MemberRow } from './member-chat-model';

import { AgentAvatar, agentTone } from '../agents/AgentIdentity';
import './chat-surfaces.css';
export interface ChatMember {id:string;label:string;logo?:string;preferredNodeId?:string}
type PendingSend = {requestId:string;expectedAgentId:string;text:string;originalDraft:string};
interface Props {run:WorkflowRunDetail;member:ChatMember;onClose:()=>void;onRunChanged?:()=>void}
export function MemberChatPanel(props:Props){
  return createPortal(<MemberChatSurface key={props.run.id+':'+props.member.id} {...props}/>,document.body);
}
function MemberChatSurface({run,member,onClose,onRunChanged}:Props){
  const modal=useRef<HTMLDialogElement>(null);
  const [selected,setSelected]=useState('');
  const [drafts]=useState(()=>new Map<string,string>());
  const bindings=useLiveSnapshot(()=>fetchMemberChannels(run.id,member.id));
  useLiveRefresh(bindings.connected,bindings.refresh,{runId:run.id,accepts:({raw})=>raw?.type==='dag.amended'||raw?.type==='run.frozen'});
  const channels=bindings.data?.agentId===member.id?bindings.data.channels:[];
  const channel=chooseMemberChannel(channels,selected,member.preferredNodeId);
  useEffect(()=>{const dialog=modal.current;if(!dialog)return;const el=document.activeElement;
    dialog.showModal();return()=>{dialog.close();if(el instanceof HTMLElement && el.isConnected)el.focus();};},[]);
  return <dialog data-member-chat={member.id} ref={modal} aria-label={member.label+'成员对话'}
    onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===modal.current){const r=modal.current.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)onClose();}}}
    className="m-auto h-[min(83dvh,760px)] w-[min(94vw,760px)] max-w-none overflow-hidden rounded-2xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/30">
    <div className="flex h-full min-h-0 flex-col">
      <header data-agent-tone={agentTone(member.id)} className="agent-brand-surface chat-identity-header flex items-center gap-3 border-b border-line px-4 py-3 sm:px-6">
        <AgentAvatar agentId={member.id} src={member.logo} label={member.label} className="size-9 shrink-0"/>
        <div className="min-w-0 flex-1"><h2 className="truncate text-base font-semibold">{member.label}</h2><p className="truncate text-xs text-muted">成员对话 · {run.title}</p></div>
        <button type="button" aria-label="关闭成员对话" onClick={onClose} className="grid size-8 place-items-center rounded-full hover:bg-subtle"><X className="size-4"/></button>
      </header>
      {channel ? <>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-xs sm:px-6">
          <span className="text-muted">对话范围</span>
          <RoundedSelect aria-label="选择成员对话范围" data-member-channel={channelKey(channel)} value={channelKey(channel)}
            onChange={e=>setSelected(e.target.value)} className="studio-control max-w-full">
            {channels.map(c=><option key={channelKey(c)} value={channelKey(c)}>{c.kind==='node'?'任务':'角色'} · {c.title}</option>)}
          </RoundedSelect>
          <span className="text-[11px] text-muted">按任务或角色保存历史，不是 CLI 原生会话。</span>
        </div>
        <ReplyScope run={run}><MemberThread key={channelKey(channel)} drafts={drafts} run={run} member={member} channel={channel} onRunChanged={onRunChanged} onBindingChanged={bindings.reload}/></ReplyScope>
      </> : <div role="status" className="m-auto max-w-md p-5 text-center text-sm text-muted">{bindings.loading?'正在确认成员和可用会话…':bindings.data?'该成员没有绑定可对话的任务或角色，不会将消息转给其他 Agent。':'未能读取此成员的会话绑定。'}
        {!bindings.loading && <Button className="mx-auto mt-3" variant="secondary" size="sm" onClick={bindings.reload}>重新检查</Button>}
      </div>}
    </div>
  </dialog>;
}
export function MemberThread({run,member,channel,drafts,onRunChanged,onBindingChanged}:{run:WorkflowRunDetail;member:ChatMember;channel:MemberChannel;drafts:Map<string,string>;onRunChanged?:()=>void;onBindingChanged:()=>void}){
  const state=useLiveSnapshot<{pending:boolean;available:boolean;capabilities?:SessionControlsView;messages:MemberMessage[]}>(async()=>{
    if(channel.kind==='node') { const status=await nodeMessageStatus(run.id,channel.id);return status?.agentId===member.id ? {...status,available:status.capabilities?.mode==='dialogue',messages:[]}:null; }
    const result=await fetchRoleMessages(run.id,channel.id);
    return result && result.agent?.id===member.id ? result : null;
  });
  useLiveRefresh(state.connected,state.refresh,{runId:run.id,refreshIntervalMs:240,accepts:({raw})=>
    !raw?.type || raw.type==='agent.activity'||raw.type==='role.message'||raw.type==='node.message'});
  const messages=useMemo<MemberMessage[]>(()=>channel.kind==='role'?(state.data?.messages??[]):
    (run.nodeConversations[channel.id]??[]).flatMap(m=>m.role==='user'||m.role==='agent'?[{id:m.id,role:m.role,at:m.at,text:m.text}]:[]),
    [channel.kind,channel.id,state.data,run.nodeConversations]);
  const rows=useMemo(()=>memberRows(channel,messages,run.events,member),[channel,messages,run.events,member.id,member.label]);
  const [unconfirmed,setUnconfirmed]=useState<PendingSend>();
  const [receiptPending,setReceiptPending]=useState<PendingSend>();
  const [deliveryNote,setDeliveryNote]=useState('');
  const draftKey=memberDraftKey(run.id,member.id,channel);
  const [draft,setDraft]=useState(()=>drafts.get(draftKey)??''), [error,setError]=useState(''), [sending,setSending]=useState(false), [limit,setLimit]=useState(60);
  const lock=useRef(false), follow=useRef(true), scroll=useRef<HTMLDivElement>(null), [following,setFollowing]=useState(true);
  const busy=sending||!!state.data?.pending;
  const requestToCheck=unconfirmed ?? receiptPending;
  const [stopping,setStopping]=useState(false);
  async function stopReply(){
    if(stopping||!state.data?.capabilities?.canStop)return;
    setStopping(true); setError('');
    try {
      if(channel.kind==='node') await stopNodeMessage(run.id,channel.id,member.id,state.data.capabilities.stopTurnId);
      else await stopRoleTurn(run.id,channel.id,member.id,state.data.capabilities.stopTurnId);
    } catch(e) { setError(e instanceof Error?e.message:'无法停止当前回复。'); }
    finally { setStopping(false); state.reload(); onRunChanged?.(); }
  }
  const available=channel.available && state.data?.available===true;
  useLayoutEffect(()=>{const el=scroll.current;if(el&&follow.current)el.scrollTop=el.scrollHeight;},[rows,busy]);
  const followBottom=()=>{follow.current=true;setFollowing(true);const el=scroll.current;if(el)el.scrollTop=el.scrollHeight;};
  useEffect(()=>{
    if(!requestToCheck)return;
    let gone=false;
    const request=requestToCheck;
    async function check(){
      const nodeState=channel.kind==='node' ? await nodeMessageStatus(run.id,channel.id,request.requestId) : null;
      const roleState=channel.kind==='role' ? await fetchRoleMessages(run.id,channel.id) : null;
      if(gone)return;
      const roleTurnId=channel.kind==='role' ? 'role-'+channel.id+'-'+request.requestId : '';
      const received=nodeState?.receipt?.requestId===request.requestId ||
        roleState?.messages.some(message=>message.role==='user'&&message.turnId===roleTurnId);
      if(!received)return;
      const phase=nodeState?.receipt?.phase ?? (
        roleState?.messages.some(message=>message.role!=='user'&&message.turnId===roleTurnId) ? 'finished' :
        roleState?.pending ? 'pending' : 'reply-unconfirmed');
      setDraft(current=>current===request.originalDraft?'':current);
      setUnconfirmed(current=>current?.requestId===request.requestId?undefined:current);
      setError('');
      if(phase!=='pending'){
        setReceiptPending(current=>current?.requestId===request.requestId?undefined:current);
        setDeliveryNote(phase==='reply-unconfirmed'?'消息已记录，未收到完整答复；不会自动重发。':'');
      }else{
        setReceiptPending(request);
        setDeliveryNote('消息已记录，等待答复…');
      }
    }
    let inFlight=false;
    const tick=async()=>{
      if(inFlight||gone)return;
      inFlight=true;
      try{await check();}finally{inFlight=false;}
    };
    void tick();
    const timer=window.setInterval(()=>void tick(),1500);
    return()=>{gone=true;window.clearInterval(timer);};
  },[requestToCheck,channel.kind,channel.id,run.id]);

  async function send(retry?:PendingSend){
    if(lock.current || !state.data)return;
    const text=draft.trim();
    if(!retry&&(busy||requestToCheck||!available||!text))return;
    const request=retry??{requestId:crypto.randomUUID(),text,expectedAgentId:member.id,originalDraft:draft};
    const { originalDraft,...payload }=request;
    // Never restore an in-flight or ambiguous send as a fresh draft.
    if(drafts.get(draftKey)===originalDraft)drafts.delete(draftKey);
    lock.current=true;setSending(true);setError('');setDeliveryNote('');followBottom();
    try{
      if(channel.kind==='node'){
        const receipt=await submitNodeTurn(run.id,channel.id,payload);
        if(!receipt.accepted||receipt.requestId!==request.requestId||!receipt.turnId)throw new Error('无法核对发送回执。');
      }else{
        const receipt=await submitRoleTurn(run.id,channel.id,payload);
        if(!receipt.accepted||receipt.turnId!=='role-'+channel.id+'-'+request.requestId)throw new Error('无法核对发送回执。');
      }
      setReceiptPending(request);
      setUnconfirmed(undefined);
      setDeliveryNote('消息已记录，等待答复…');
      setDraft(current=>current===originalDraft?'':current);
    }catch(e){
      if(e instanceof HttpOperationError&&e.status>=400&&e.status<500){
        setUnconfirmed(undefined);
        setError(e.message);onBindingChanged();
      }else{
        setUnconfirmed(request);
        setError('暂未确认是否送达。重试会使用同一条发送记录。');
      }
    }finally{lock.current=false;setSending(false);state.reload();onRunChanged?.();}
  }
  return <>
    <div ref={scroll} className="workspace-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 sm:px-6" aria-label="成员对话记录" tabIndex={0}
      onScroll={e=>{const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<60;setFollowing(follow.current);}}>
      {rows.length>limit && <button type="button" className="text-xs text-accent" onClick={()=>{follow.current=false;setFollowing(false);setLimit(l=>l+60);}}>显示更早记录</button>}
      {!rows.length && state.data && <div className="mx-auto mt-8 max-w-sm text-center"><h3 className="text-sm font-semibold">与{member.label}聊聊{channel.title}</h3>
        <p className="mt-1 text-xs leading-5 text-muted">可以询问这项工作的依据、进展或下一步。这里的问答不会修改任务。</p></div>}
      {rows.slice(-limit).map(row=><MemberChatRow key={row.id} row={row} member={member.label} memberId={member.id} memberLogo={member.logo} scope={channel.kind}/>)}
      {busy && !deliveryNote && <p role="status" className="text-xs text-muted">正在等待{member.label}的公开答复…</p>}
    </div>
    {!following&&<button type="button" className="mx-auto rounded-full border border-line px-3 py-1 text-xs text-accent" onClick={followBottom}>回到最新消息 ↓</button>}
    <form onSubmit={e=>{e.preventDefault();void send();}} className="shrink-0 space-y-1 border-t border-line px-4 py-3 sm:px-6">
      <SessionControls surface="member" value={state.data?.capabilities} requesting={stopping} onStop={() => void stopReply()}/>
      <div className="flex items-end gap-2 rounded-xl border border-line bg-surface p-2 focus-within:border-accent">
        <textarea aria-label="给成员的消息" placeholder={'给'+member.label+'发消息…'} rows={2} maxLength={8000}
          className="min-w-0 flex-1 resize-none bg-transparent px-1 text-sm leading-6 outline-none" value={draft}
          onChange={e=>{
            const text=e.target.value;
            if(text)drafts.set(draftKey,text);else drafts.delete(draftKey);
            setDraft(text);
          }}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.preventDefault();void send();}}}/>
        <Button type="submit" aria-label="发送给当前成员" size="sm" disabled={!available||busy||!!requestToCheck||!draft.trim()}><Send className="size-3.5"/>发送</Button>
      </div>
      {!state.data && !state.loading ? <p className="mt-1.5 text-xs text-muted" role="status">
        暂时无法确认当前会话。
        <Button type="button" size="sm" variant="link" data-thread-retry onClick={()=>{void state.refresh();onBindingChanged();}}>重新读取</Button>
      </p> : <p className="mt-1.5 text-[11px] text-muted">{state.loading?'正在读取会话状态…':!available?'当前不能向这位成员发送消息。':'Enter 发送 · Shift+Enter 换行 · 不会中断任务'}</p>}
      {deliveryNote && <p role="status" className="mt-1 text-xs text-muted">{deliveryNote}</p>}
      {unconfirmed && <Button type="button" variant="secondary" size="sm" disabled={sending||!state.data}
        onClick={()=>void send(unconfirmed)}>重试同一条消息</Button>}
      {error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}
    </form>
  </>;
}
export function MemberChatRow({row,member,memberId,memberLogo,scope}:{row:MemberRow;member:string;memberId?:string;memberLogo?:string;scope:'role'|'node'}){
  if(row.kind==='activity')return <details className="rounded-xl border border-line px-3 py-2 text-xs text-muted"><summary className="cursor-pointer">执行记录 · {row.items.length} 条</summary>
    <ul className="mt-2 space-y-1">{row.items.map(i=><li key={i.id}><time dateTime={i.at}>{formatClock(i.at)}</time> · {i.text}</li>)}</ul></details>;
  const m=row.message, human=m.role==='user';
  const label=human?'你':row.kind==='summary'?('公开摘要 · '+(m.author||'未记录发言成员')):row.kind==='reply'?('执行时的公开输出 · '+(m.author||'未记录发言成员')):m.role==='system'?'系统':m.author|| (scope==='node'?'任务历史 · 节点回复':member);
  const known=!!m.author&&[memberId,member].some(s=>s?.toLowerCase()===m.author?.toLowerCase());
  const model=m.model;
  return <><article className={human?'ml-auto max-w-[85%] rounded-2xl bg-accent-soft px-3 py-2.5':'min-w-0 space-y-1'} data-speaker={m.role}>
    <header className="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-muted">{m.role==='agent'&&<AgentAvatar agentId={known?memberId:undefined} src={known?memberLogo:undefined} label={m.author||'Agent'} className="size-5 shrink-0"/>}<span>{label}</span>{m.role==='agent'&&model&&<span className="chat-model-chip" title={chatModelId(model)}>{chatModelLabel(model)}</span>}<time dateTime={m.at}>{formatClock(m.at)}</time></header>
    {m.role==='agent'?<AgentReply text={m.text}/>:<p className="whitespace-pre-wrap break-words text-sm">{m.text}</p>}
    {human && m.interrupted && <p className="mt-1 text-xs text-muted">已发送，回复未完成。不会自动重发。</p>}
  </article>
  {human && m.interrupted && m.savedPartial && <article data-speaker="agent" className="space-y-1 rounded-xl border border-line p-3">
    <p className="text-xs font-semibold text-muted">未完成回复 · 已保留的正文</p>
    <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{m.savedPartial}</p>
  </article>}</>;
}