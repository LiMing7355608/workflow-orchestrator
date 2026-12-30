import { runDisplayTitle } from '../../lib/run-version';
import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, ChevronRight, ClipboardCheck, Clock3, SlidersHorizontal, X } from 'lucide-react';
import type { WorkflowRunDetail } from '../../types/workflow';
import { intentKey, readSupervisor, sendSupervisor, type SupervisorDelivery,
  type SupervisorState } from '../../lib/run-supervisor';
import { useLiveRefresh } from '../../lib/use-api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import { Button } from '../ui/Button';
import { ReceiptLog } from './SupervisorAudit';
import { RunCompletionActions, iterationBaseline } from './VersionIteration';
import './supervisor.css';

export function SupervisorDesk({run,onChanged,onDiscuss,onNode,entryRef}:{
  run:WorkflowRunDetail;onChanged:()=>void;onDiscuss:()=>void;onNode?:(id:string)=>void;entryRef?:Ref<HTMLButtonElement>;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const title=useId();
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
    {typeof document!=='undefined' && createPortal(<dialog className="supervisor-desk" ref={dialog} aria-labelledby={title} onClose={()=>setOpen(false)}
        onClick={e=>{if(e.target===dialog.current)dialog.current?.close();}}>
      <div className="supervisor-inner">
        <header className="supervisor-heading">
          <div className="min-w-0 flex-1"><h2 id={title}>运行监督</h2><p title={runDisplayTitle(run)}>{runDisplayTitle(run)}</p></div>
          <Button variant="ghost" size="icon" aria-label="关闭运行监督" onClick={()=>dialog.current?.close()}><X className="size-4"/></Button>
        </header>
        {current?.enabled ? <SupervisorControls run={run} state={current} stale={snap.stale} snapshotAt={snap.lastSuccessAt}
          onNode={onNode?id=>{dialog.current?.close();onNode(id);}:undefined} onDiscuss={()=>{dialog.current?.close();onDiscuss();}} onChanged={()=>{snap.refresh();onChanged();}}/> :
          <p className="supervisor-unavailable" role="status">{snap.loading?'正在读取监督状态…':current?'这轮未启用监督。':'无法读取监督状态，暂不允许提交。'}
            {!snap.loading&&!current&&<Button size="sm" variant="link" onClick={snap.reload}>重新读取</Button>}</p>}
      </div>
    </dialog>,document.body)}
  </>;
}

type VersionBase={graph:number;delivery?:string};
const currentDelivery=(state:SupervisorState)=>state.deliveries.find(d=>d.version===state.deliveryVersion);

export function deliveryConfirmationBlock(run:WorkflowRunDetail,state:SupervisorState,base:VersionBase,
  stale:boolean):string|undefined {
  if (run.recoveryIssue) return '运行记录待恢复核验，暂不能确认。';
  if (stale) return '当前为上次读取的记录，请重新读取。';
  if (base.graph!==state.graphVersion || base.delivery!==state.deliveryVersion ||
      (run.graphVersion!==undefined && run.graphVersion!==state.graphVersion)) return '版本已变更，请重新读取并核对。';
  if (run.status==='paused') return '运行已暂停，请先恢复运行。';
  if (run.status==='completed') return '本轮状态正在同步，请重新读取。';
  const delivery=currentDelivery(state);
  if (!state.awaitingConfirmation || !delivery || delivery.graphVersion!==state.graphVersion)
    return '尚无可核验的当前交付版本。';
  if (!run.nodes.length || run.nodes.some(n=>n.status!=='completed') || state.holds.length || run.pendingApprovals?.length)
    return '仍有未完成、暂缓或待审批的节点，请先处理。';
}

function DeliveryEvidence({delivery}:{delivery:SupervisorDelivery}) {
  return <div className="supervisor-evidence">
    {delivery.graphVersion!==undefined&&<p>对应图 v{delivery.graphVersion}{delivery.at?' · '+new Date(delivery.at).toLocaleString():''}</p>}
    {delivery.nodeIds?.length?<p>关联节点：{delivery.nodeIds.join('、')}</p>:null}
    {Boolean(delivery.approvalIds?.length)&&<p>对应审批：{delivery.approvalIds!.join('、')}</p>}
    {Array.isArray(delivery.outputs)&&delivery.outputs.map((o,i)=><p key={i}>{o.nodeId} · {o.commit??o.revision}</p>)}
  </div>;
}

export function SupervisorControls({run,state,stale=false,snapshotAt,onChanged,onDiscuss,onNode}:{
  run:WorkflowRunDetail;state:SupervisorState;stale?:boolean;snapshotAt?:number;onChanged:()=>void;onDiscuss?:()=>void;onNode?:(id:string)=>void;
}) {
  const [base,setBase]=useState<VersionBase>(()=>({graph:state.graphVersion,delivery:state.deliveryVersion}));
  const [busy,setBusy]=useState(false), lock=useRef(false);
  const [error,setError]=useState('');
  const [submitted,setSubmitted]=useState(false);
  const [refreshAfter,setRefreshAfter]=useState<{at?:number}>();
  const intent=useRef<ReturnType<typeof intentKey>|null>(null);
  const reason=deliveryConfirmationBlock(run,state,base,stale);
  const awaiting=state.awaitingConfirmation&&run.status!=='completed';
  const confirmed=run.status==='completed'&&!state.awaitingConfirmation&&!stale&&!run.recoveryIssue&&
    (run.graphVersion===undefined||run.graphVersion===state.graphVersion);
  const delivery=currentDelivery(state);
  const prior=state.deliveries.filter(d=>d!==delivery);
  const cooldown=Boolean(error||submitted||refreshAfter);
  const canConfirm=awaiting&&!reason&&!busy&&!cooldown&&Boolean(base.delivery);
  const canIterate=confirmed&&Boolean(iterationBaseline(run));
  const blockedId=useId();
  const completedCount=run.nodes.filter(n=>n.status==='completed').length;

  useEffect(()=>{
    if (confirmed) {setError('');setSubmitted(false);setRefreshAfter(undefined);return;}
    if (!refreshAfter||stale||snapshotAt===undefined||snapshotAt===refreshAfter.at)return;
    // A newly read version must be reviewed again by the user. Never resubmit
    // as part of a reload. Keep an unresolved request ID for exact-id replay.
    setBase({graph:state.graphVersion,delivery:state.deliveryVersion});
    setError('');setRefreshAfter(undefined);
  },[confirmed,refreshAfter,stale,snapshotAt,state.graphVersion,state.deliveryVersion]);

  function recheck() {
    // Retake both read-only snapshots, not just the local version number.
    setRefreshAfter({at:snapshotAt});
    onChanged();
  }
  async function confirmDelivery() {
    if (lock.current || !canConfirm || !base.delivery) return;
    const command = {kind:'confirm' as const, deliveryVersion:base.delivery};
    lock.current=true;setBusy(true);setError('');
    try{
      const key=intentKey(intent.current,[run.id,base.graph,command]);
      intent.current=key;
      const receipt=await sendSupervisor(run.id,key.id,base.graph,command);
      if(receipt.ok!==true || receipt.requestId!==key.id || !Number.isSafeInteger(receipt.graphVersion) ||
          receipt.kind!=='confirm' || receipt.actor!=='user' || receipt.deliveryVersion!==command.deliveryVersion)
        throw new Error('未获得匹配本版本的确认回执。');
      setSubmitted(true);
      onChanged();
    }catch(ex){
      setError(ex instanceof Error?ex.message:'没有收到有效回执。');
      onChanged();
    } finally {lock.current=false;setBusy(false);}
  }

  const status=confirmed?'已确认':run.recoveryIssue?'待核验':run.status==='paused'?'已暂停':
    awaiting?'待确认':run.status==='completed'?'状态同步中':run.status==='failed'?'受阻':'推进中';
  const tone=confirmed?'success':run.recoveryIssue||run.status==='paused'||awaiting?'warning':run.status==='failed'?'danger':'neutral';
  const showRefresh=!confirmed&&(Boolean(error||refreshAfter||submitted||stale)||
    run.status==='completed'||(Boolean(reason)&&awaiting&&!run.recoveryIssue&&run.status!=='paused'));
  const holds=state.holds.length,pending=run.pendingApprovals?.length??run.nodes.filter(n=>n.status==='waiting_approval').length;
  const showBlockers=holds>0||pending>0||Boolean(state.pendingAmendment);
  const statusMessage=submitted?'确认回执已登记，正在核对最终状态。':
    refreshAfter?(stale?'读取未成功，仍保留上次记录。':'正在读取最新记录…'):error?'交付未确认：'+error:
    awaiting&&reason?reason:stale?'当前为上次读取的记录，请重新读取。':
    run.recoveryIssue?'运行记录待恢复核验，暂不能操作。':run.status==='completed'&&!confirmed?'运行状态正在同步，请重新读取。':
    run.status==='paused'?'新派发与改图已暂停。请从运行页面恢复。':undefined;

  return <section className="supervisor-body" aria-label="当前交付与监督记录" aria-busy={busy||undefined}>
    <div className="supervisor-current">
      <div className="supervisor-current-icon" data-tone={tone}>{confirmed?<CheckCircle2 aria-hidden="true"/>:<ClipboardCheck aria-hidden="true"/>}</div>
      <div className="supervisor-current-copy"><h3>{delivery?'交付 v'+delivery.version:'当前执行'}</h3>
        <div>图 v{state.graphVersion}<span aria-hidden="true"> · </span>{completedCount}/{run.nodes.length} 节点完成</div>
      </div>
      <span className="supervisor-state" data-tone={tone}>{tone==='success'?<CheckCircle2 aria-hidden="true"/>:tone==='warning'?<Clock3 aria-hidden="true"/>:null}{status}</span>
    </div>
    {statusMessage&&<div className="supervisor-notice" id={blockedId} data-tone={error&&!refreshAfter?'danger':'warning'} role={error&&!refreshAfter?'alert':'status'}>
      <span>{statusMessage}</span>
      {showRefresh&&<Button size="sm" variant="link" onClick={recheck} disabled={busy}>重新读取</Button>}
    </div>}
    {awaiting&&!statusMessage&&<p className="supervisor-hint">确认后结束本轮，下一版可从本次交付开始。</p>}
    {confirmed&&<p className="supervisor-hint">本轮已结束，交付及运行记录已保留。</p>}
    <div className="supervisor-actions">
      {awaiting&&state.deliveryVersion&&<Button disabled={!canConfirm} aria-describedby={statusMessage?blockedId:undefined}
        onClick={()=>void confirmDelivery()}>{busy?'正在确认…':'确认交付 v'+state.deliveryVersion+' · 结束本轮'}</Button>}
      {canIterate&&<RunCompletionActions run={run} entryOnly entryLabel="基于本版迭代"/>}
      {confirmed&&!canIterate&&<small className="text-muted">暂无可核验的集成交付基线。</small>}
      {onDiscuss&&run.status!=='completed'&&<Button variant="secondary" onClick={onDiscuss}>{awaiting?'反馈交付问题':'向编排器反馈'}</Button>}
    </div>
    {state.adapterStatus==='degraded'&&<p role="status" className="supervisor-adapter">PM 暂不可用：{state.degradedReason||'连接待恢复，暂缓事项仍保留。'}</p>}
    {showBlockers&&<details className="supervisor-disclosure" open={!awaiting||undefined}>
      <summary><ChevronRight aria-hidden="true"/>暂缓与阻塞<span>{holds+pending+(state.pendingAmendment?1:0)} 项</span></summary>
      <div className="supervisor-evidence">
        {state.holds.map(h=><p key={h.nodeId}><strong>{run.nodes.find(n=>n.id===h.nodeId)?.title??h.nodeId}</strong>：{h.reason}</p>)}
        {run.pendingApprovals?.map(a=><div key={a.id} className="flex flex-wrap items-center justify-between gap-1.5 py-1 text-xs"><span><strong>{run.nodes.find(n=>n.id===a.nodeId)?.title??a.nodeId}</strong> · {a.reworkOnly?'审查要求修改':'等待审批'}</span>{onNode&&<Button size="sm" variant="link" onClick={()=>onNode(a.nodeId)}>{a.reworkOnly?'查看返工回执':'查看审批单'}</Button>}</div>)}
        {!run.pendingApprovals&&pending>0&&<p>{pending} 项人工审批未完成，请在运行记录中处理。</p>}
        {state.pendingAmendment&&<p>有一项编排调整待核对，请在 PM 对话处理。</p>}
      </div>
    </details>}
    {delivery&&<details className="supervisor-disclosure">
      <summary><ChevronRight aria-hidden="true"/>交付凭据<span>{delivery.outputs?.length?delivery.outputs.length+' 项节点凭据':undefined}</span></summary>
      <DeliveryEvidence delivery={delivery}/>
    </details>}
    {prior.length>0&&<details className="supervisor-disclosure">
      <summary><ChevronRight aria-hidden="true"/>历史交付<span>{prior.length} 版</span></summary>
      {prior.map(d=><details key={d.version} className="supervisor-history-item"><summary>交付 v{d.version} · {d.at&&new Date(d.at).toLocaleString()}</summary><DeliveryEvidence delivery={d}/></details>)}
    </details>}
    {Boolean(state.receipts?.length)&&<details className="supervisor-disclosure">
      <summary><ChevronRight aria-hidden="true"/>最近操作回执<span>{state.receipts!.length} 条</span></summary>
      <div className="supervisor-evidence"><ReceiptLog items={state.receipts!} limit={state.receipts!.length}/></div>
    </details>}
  </section>;
}
