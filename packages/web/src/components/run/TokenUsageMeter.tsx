import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { TokenUsageView } from '../../types/operations';
import './run-usage-meter.css';

const count = (n?:number) => n !== undefined && Number.isFinite(n) && n >= 0 ? n : undefined;
const exact = (n?:number) => n === undefined ? '—' : n.toLocaleString('en-US');
const compact = (n?:number) => n !== undefined && n >= 1_000_000
  ? new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1}).format(n)
  : exact(n);

// Coverage is receipt completeness, not a token quota or live context size.
// A recent input receipt must never be subtracted from the run-wide total.
export function usageMeterSummary(data?:TokenUsageView|null, loading=false) {
  const total=count(data?.total);
  const tracked=count(data?.tracked), reported=count(data?.totalsReported);
  const historyIncomplete=data?.historyIncomplete===true, measurementIncomplete=data?.measurementIncomplete===true;
  // A legacy gap leaves the true all-meeting denominator unknown. Otherwise
  // this is receipt coverage, even if the current measured subtotal may grow.
  const coverage=!historyIncomplete && tracked !== undefined && tracked>0 && reported !== undefined && reported<=tracked
    ? reported/tracked : undefined;
  const recentInput=count(data?.rows.find(row=>count(row.tokens?.input)!==undefined)?.tokens?.input);
  const partial=historyIncomplete||measurementIncomplete||(coverage!==undefined&&coverage<1);
  const state=total!==undefined ? partial?'partial':coverage===1?'complete':'unknown'
    : loading?'loading':!data?'unavailable':tracked===0&&!historyIncomplete&&!measurementIncomplete?'empty':'unreported';
  const label=state==='partial'?'部分':state==='complete'?'已上报':state==='loading'?'读取中':
    state==='empty'?'暂无记录':state==='unreported'?(historyIncomplete?'历史未报':'未上报'):state==='unavailable'?'不可用':'覆盖未知';
  return {total,tracked,reported,coverage,recentInput,state,label,display:compact(total),exact:exact(total),
    historyIncomplete,measurementIncomplete,
    knownCoverageLabel:historyIncomplete&&tracked!==undefined&&tracked>0&&reported!==undefined&&reported<=tracked?String(reported)+' / '+String(tracked)+' 次调用':undefined,
    coverageLabel:historyIncomplete?'历史记录不完整':coverage===undefined?'未知':String(reported)+' / '+String(tracked)+' 次调用'};
}

export function TokenUsageMeter({data,loading=false,scope='run',ledger}:{data?:TokenUsageView|null;loading?:boolean;scope?:'run'|'meeting';ledger?:{id:string;open:boolean;show:()=>void}}){
  const summary=usageMeterSummary(data,loading);
  const id=useId();
  const anchor=useRef<HTMLButtonElement>(null);
  const panel=useRef<HTMLDivElement>(null);
  const close=useRef<HTMLButtonElement>(null);
  const [open,setOpen]=useState(false);
  const [position,setPosition]=useState({top:0,left:8,width:272});
  const place=()=>{
    if(!anchor.current)return;
    const rect=anchor.current.getBoundingClientRect();
    const width=Math.min(288, Math.max(0,window.innerWidth-16));
    const height=panel.current?.offsetHeight??176;
    const top=rect.bottom+7+height<=window.innerHeight-8
      ? rect.bottom+7 : Math.max(8,rect.top-height-7);
    setPosition({top,left:Math.max(8,Math.min(window.innerWidth-width-8,rect.right-width)),width});
  };
  const dismiss=(returnFocus=false)=>{setOpen(false);if(returnFocus)anchor.current?.focus({preventScroll:true});};
  useEffect(()=>{
    if(!open)return;
    place();
    close.current?.focus({preventScroll:true});
    const pointer=(event:PointerEvent)=>{
      if(event.target instanceof Node&&!anchor.current?.contains(event.target)&&!panel.current?.contains(event.target))dismiss();
    };
    const key=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();dismiss(true);}
    };
    const resize=()=>place();
    document.addEventListener('pointerdown',pointer);
    document.addEventListener('keydown',key);
    window.addEventListener('resize',resize);
    window.addEventListener('scroll',resize,true);
    return ()=>{
      document.removeEventListener('pointerdown',pointer);document.removeEventListener('keydown',key);
      window.removeEventListener('resize',resize);window.removeEventListener('scroll',resize,true);
    };
  },[open]);
  const description=(scope==='meeting'?'本会议':'')+'累计已上报 Token '+summary.exact+'，'+summary.label+'；总量上报覆盖 '+summary.coverageLabel+
    '；最近有记录的输入 '+exact(summary.recentInput)+'。仪表不是上下文占用比例。'+
    (summary.knownCoverageLabel?'已记录范围 '+summary.knownCoverageLabel+'。':'')+
    (summary.measurementIncomplete?'部分调用尚未结算或回执不完整。':'')+(scope==='meeting'?'没有价格数据，不代表实际费用。':'');
  return <span className="run-usage run-usage-meter" data-usage-state={summary.state} data-usage-scope={scope}>
    <button type="button" ref={anchor} className="run-usage-meter-trigger" aria-label={description+' 查看用量详情'}
      aria-haspopup="dialog" aria-expanded={ledger?.open ?? open} aria-controls={ledger ? (ledger.open ? ledger.id : undefined) : open ? id : undefined} title={description}
      data-usage-coverage={summary.coverage===undefined?'unknown':summary.coverage}
      onClick={()=>{if(ledger){ledger.show();return;}if(open)dismiss();else {place();setOpen(true);}}}>
      <svg className="run-usage-dial" width="24" height="20" viewBox="0 0 24 20" fill="none" aria-hidden="true">
        <path d="M 3 14 A 9 9 0 0 1 21 14" pathLength="100" className="usage-dial-track"/>
        {summary.coverage!==undefined && summary.coverage>0 &&
          <path d="M 3 14 A 9 9 0 0 1 21 14" pathLength="100" className="usage-dial-fill" strokeDasharray={String(summary.coverage*100)+' 100'}/>}
        <circle cx="12" cy="14" r="1.65" className="usage-dial-center"/>
      </svg>
      <strong className="run-usage-amount">{summary.display}</strong><span className="run-usage-unit">Token</span>
      {summary.state!=='complete'&&<span className="run-usage-coverage-label">{summary.label}</span>}
    </button>
    {open&&typeof document!=='undefined'&&createPortal(
      <div id={id} ref={panel} className="run-usage-popover" role="dialog" aria-label="Token 用量详情" style={position}>
        <header><strong>Token 用量</strong><button ref={close} type="button" onClick={()=>dismiss(true)} aria-label="关闭用量详情"><X size={15}/></button></header>
        <dl>
          <div><dt>累计已上报</dt><dd>{summary.exact}</dd></div>
          <div><dt>最近有记录的输入</dt><dd>{exact(summary.recentInput)}</dd></div>
          <div><dt>总量上报覆盖</dt><dd>{summary.coverageLabel}</dd></div>
          {summary.knownCoverageLabel&&<div><dt>已记录范围</dt><dd>{summary.knownCoverageLabel}</dd></div>}
        </dl>
        <p>仪表展示调用上报完整度，不是模型上下文或额度占用；部分上报的累计值只是已知小计。</p>
        {summary.historyIncomplete&&<p>旧会议记录没有完整用量账本，无法推算历史消费。</p>}
        {summary.measurementIncomplete&&<p>部分调用尚未结算或回执不完整，已上报值可能继续变化。</p>}
        {scope==='meeting'&&<p>仅统计本次会议，不包含关联运行；没有价格数据，不代表实际费用。</p>}
      </div>,document.body)}
  </span>;
}
