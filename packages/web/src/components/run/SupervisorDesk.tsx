import { useEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { SlidersHorizontal, X } from 'lucide-react';
import type { WorkflowRunDetail } from '../../types/workflow';
import { commandLabel, humanError, intentKey, readSupervisor, sendSupervisor,
  type SupervisorState } from '../../lib/run-supervisor';
import { useLiveRefresh } from '../../lib/use-api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import { Button } from '../ui/Button';
import { ReceiptLog } from './SupervisorAudit';
import './supervisor.css';

export function SupervisorDesk({run,onChanged,onDiscuss,entryRef}:{
  run:WorkflowRunDetail;onChanged:()=>void;onDiscuss:()=>void;entryRef?:Ref<HTMLButtonElement>;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false);
  const snap=useLiveSnapshot(()=>readSupervisor(run.id),{retainOnError:true});
  useLiveRefresh(true,snap.refresh,{runId:run.id,accepts:({raw})=>!raw?.type || /^(supervisor\.|run\.|dag\.|approval\.|node\.(started|completed|interrupted|failed|reset))/.test(raw.type)});
  useEffect(()=>()=>dialog.current?.close(),[]);
  const current=snap.data;
  const holds=current?.holds?.length??0;
  const awaiting=current?.awaitingConfirmation && run.status!=='completed';
  return <>
    <button type="button" ref={entryRef} className="run-view-context" data-supervisor-entry="" aria-haspopup="dialog" aria-expanded={open}
      aria-label={awaiting?'运行监督：待确认完成':'运行监督'} title="编排器监督记录与交付确认"
      onClick={()=>{setOpen(true);dialog.current?.showModal();snap.refresh();}}>
      <SlidersHorizontal aria-hidden="true" size={15}/><span>{awaiting?'待确认完成':holds?'暂缓 '+holds+' 项':'运行监督'}</span>
    </button>
    {typeof document!=='undefined' && createPortal(<dialog className="supervisor-desk" ref={dialog} aria-label="编排器监督记录与交付确认" onClose={()=>setOpen(false)}
        onClick={e=>{if(e.target===dialog.current)dialog.current?.close();}}>
      {open&&<div className="supervisor-inner">
        <header className="flex items-center gap-3 border-b border-line p-4">
          <div className="min-w-0 flex-1"><h2 className="text-lg font-semibold">运行监督</h2><p className="truncate text-xs text-muted">{run.title}</p></div>
          <Button variant="secondary" size="sm" onClick={()=>{dialog.current?.close();onDiscuss();}}>与 PM 对话</Button>
          <Button variant="ghost" size="icon" aria-label="关闭运行监督" onClick={()=>dialog.current?.close()}><X className="size-4"/></Button>
        </header>
        {current?.enabled ? <SupervisorControls run={run} state={current} stale={snap.stale} onDiscuss={()=>{dialog.current?.close();onDiscuss();}} onChanged={()=>{snap.refresh();onChanged();}}/> :
          <p className="p-4 text-xs" role="status">{snap.loading?'正在读取监督状态…':current?'这轮未启用监督。':'无法读取监督状态，暂不允许提交。'}
            {!snap.loading&&!current&&<Button size="sm" variant="link" onClick={snap.reload}>重新读取</Button>}</p>}
      </div>}
    </dialog>,document.body)}
  </>;
}

export function SupervisorControls({run,state,stale=false,onChanged,onDiscuss}:{
  run:WorkflowRunDetail;state:SupervisorState;stale?:boolean;onChanged:()=>void;onDiscuss?:()=>void;
}) {
  const [base,setBase]=useState(()=>({graph:state.graphVersion,delivery:state.deliveryVersion}));
  const [busy,setBusy]=useState(false), lock=useRef(false);
  const [tab,setTab]=useState<'holds'|'delivery'>(
    state.awaitingConfirmation||run.status==='completed'?'delivery':'holds');
  const [note,setNote]=useState(''),[error,setError]=useState('');
  const intent=useRef<ReturnType<typeof intentKey>|null>(null);
  const held=new Map(state.holds.map(h=>[h.nodeId,h.reason]));
  const outdated=base.graph!==state.graphVersion || base.delivery!==state.deliveryVersion;
  const blocked=Boolean(run.recoveryIssue)||run.status==='paused'||run.status==='completed'||!run.nodes.length;
  const writesOff=busy||outdated||blocked||stale;
  function renew() {setBase({graph:state.graphVersion,delivery:state.deliveryVersion});setError('');setNote('已载入最新版本，请重新核对后提交。');intent.current=null;}
  async function confirmDelivery() {
    if (lock.current || writesOff || !base.delivery || !state.awaitingConfirmation) return false;
    const command = {kind:'confirm' as const, deliveryVersion:base.delivery};
    lock.current=true;setBusy(true);setError('');setNote('');
    try{
      intent.current=intentKey(intent.current,[run.id,base.graph,command]);
      const receipt=await sendSupervisor(run.id,intent.current.id,base.graph,command);
      if(receipt.ok!==true || receipt.requestId!==intent.current.id || !Number.isSafeInteger(receipt.graphVersion))throw new Error('未获得有效操作回执，请刷新核对。');
      setNote('服务器已记录「'+commandLabel[command.kind]+'」，图版本 '+receipt.graphVersion+'。');
      intent.current=null;setBase({graph:receipt.graphVersion,delivery:base.delivery});
      onChanged();return true;
    }catch(ex){setError(humanError(ex));onChanged();return false;}
    finally{lock.current=false;setBusy(false);}
  }
  return <section className="supervisor-body space-y-4 p-4 text-sm">
    <div className="rounded-lg border border-line bg-subtle/45 p-3">
      <strong>{run.status==='completed'?'本轮已完成':run.status==='paused'?'运行已暂停':state.awaitingConfirmation?'待你确认当前交付版本':'主程序按图推进'}</strong>
      <p className="mt-1 text-xs text-muted">当前图 v{state.graphVersion}{state.deliveryVersion && ' · 交付 v'+state.deliveryVersion} · {held.size} 个暂缓节点</p>
      <p className="mt-1 text-xs text-muted">节点调整由编排器评估和调度。你可以查看记录、反馈想法，并亲自审批和确认交付。</p>
      {run.status==='paused'&&<p role="status" className="mt-2 text-xs text-warning">新派发与改图已暂停。{run.nodes.some(n=>n.status==='running')?'仍有执行尝试正在退出，请核对节点记录。':'可以查看节点记录和待处理产物。'}只有你点击「继续」才会恢复派发。</p>}
      {state.adapterStatus==='degraded'&&<p role="status" className="mt-2 text-xs text-warning">PM 监督暂不可用：{state.degradedReason||'当前 PM 不可用，已确认的图继续运行。'} 暂停的任务不会自动解除。请检查编排器连接，恢复后向它反馈。</p>}
      {run.recoveryIssue&&<p role="alert" className="mt-2 text-xs text-warning">运行记录待恢复核验；不允许写操作。</p>}
    </div>
    {stale&&<p role="alert" className="text-xs text-warning">当前显示的是上次读取的记录，已暂停写操作。<Button size="sm" variant="link" onClick={onChanged}>重新读取</Button></p>}
    {outdated && <div role="alert" className="rounded-lg border border-warning p-3 text-xs">运行版本已变更，请重新核对后确认。
      <Button size="sm" variant="link" disabled={busy} onClick={renew}>载入最新版</Button></div>}
    <div role="group" aria-label="监督操作" className="flex flex-wrap gap-2">
      {([['holds','暂缓与阻塞'],['delivery','交付与确认']] as const).map(([key,label])=><Button
        key={key} size="sm" variant={tab===key?'primary':'secondary'} aria-pressed={tab===key} onClick={()=>setTab(key)}>{label}</Button>)}
    </div>
    {note&&<p role="status" className="text-xs text-accent">{note}</p>}
    {error&&<p role="alert" className="text-xs text-danger">{error}</p>}
    {tab==='holds' && <div className="space-y-3">
      {held.size>0?<ul className="space-y-1 text-xs">{state.holds.map(h=><li key={h.nodeId}><strong>{h.nodeId}</strong>：{h.reason}</li>)}</ul>:
        <p className="text-xs text-muted">没有由监督操作暂缓的节点。节点的依赖和人工审批仍由主程序检查。</p>}
      {onDiscuss && run.status !== 'completed' && <Button size="sm" variant="secondary" onClick={onDiscuss}>向编排器反馈运行问题</Button>}
    </div>}
    {tab==='delivery' && <div className="space-y-3">
      <h3 className="font-semibold">交付版本</h3>
      {!state.deliveries.length && <p className="text-xs text-muted">尚无待确认的交付版本。</p>}
      {state.deliveries.map(d=><details className="rounded-lg border border-line p-2 text-xs" key={d.version}>
        <summary className="cursor-pointer">交付 v{d.version} · {d.at && new Date(d.at).toLocaleString()}</summary>
        {d.graphVersion!==undefined&&<p>对应图 v{d.graphVersion}</p>}{d.nodeIds?.length?<p>关联节点：{d.nodeIds.join('、')}</p>:null}
        {Boolean(d.approvalIds?.length)&&<p>对应审批：{d.approvalIds!.join('、')}</p>}
        {Array.isArray(d.outputs)&&d.outputs.map((o,i)=><p className="break-all" key={i}>{o.nodeId} · {o.commit??o.revision}</p>)}
      </details>)}
      {state.awaitingConfirmation && base.delivery && <><p className="text-xs text-muted">确认表示结束本轮。如需调整，请先告诉编排器；这不会替你确认交付。</p>
        <Button size="sm" disabled={writesOff} onClick={()=>void confirmDelivery()}>确认交付 v{base.delivery} 并结束本轮</Button>
        {onDiscuss && <Button size="sm" variant="secondary" onClick={onDiscuss}>向编排器反馈交付问题</Button>}</>}
    </div>}
    {Boolean(state.receipts?.length) && <details className="border-t border-line pt-3 text-xs"><summary className="cursor-pointer">最近操作回执</summary>
      <ReceiptLog items={state.receipts!}/></details>}
  </section>;
}
