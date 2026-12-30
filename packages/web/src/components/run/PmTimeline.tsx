import { CheckCircle2, ChevronRight, FileText } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type { WorkflowEvent, WorkflowRunDetail } from '../../types/workflow';
import { pmTimeline, rowKey, safeReplyText, type PmRow } from '../../lib/pm-timeline';
import { formatClock } from '../../lib/format';
import { commandLabel } from '../../lib/run-supervisor';
import { publicOutput } from '../../lib/live-run-output';
import { MarkdownText } from '../ui/MarkdownDocument';
import { AgentReply } from './AgentReply';
import { ConversationEntryItem } from './ConversationBubbles';
import { ToolEventRow } from './ToolEventRow';

type Disclosure={open:boolean;toggle:()=>void};
function Fold({state,title,children,variant='item'}:{state:Disclosure;title:ReactNode;children:ReactNode;variant?:string}){
  return <details data-pm-fold={variant} className="pm-disclosure" open={state.open}>
    <summary onClick={e=>{e.preventDefault();state.toggle();}}><ChevronRight size={14} aria-hidden="true"/>{title}</summary>
    <div className="pm-fold-body">{children}</div>
  </details>;
}
function CopyText({text}:{text:string}){
  const [message,setMessage]=useState('');
  return <span className="pm-copy-action inline-flex items-center gap-1 text-[11px] text-muted">
    <button type="button" className="min-h-6 text-accent" onClick={async()=>{
      try{await navigator.clipboard.writeText(text);setMessage('已复制');}catch{setMessage('请选中正文复制');}
    }}>复制正文</button><span role="status">{message}</span></span>;
}
function Activity({event:e,active,safeText,disclosure}:{event:WorkflowEvent;active:boolean;safeText?:string;disclosure:Disclosure}) {
  if(e.kind==='tool') return <ToolEventRow event={e} disclosure={disclosure}/>;
  const receipt=e.supervisorReceipt;
  const reply=publicOutput(e);
  const label=receipt?'服务端已执行':e.kind==='error'?'调用失败':e.kind==='usage'?'用量记录':!reply?'运行状态':
    e.kind==='summary'?'模型公开摘要（非执行回执）':'模型公开输出（非执行回执）';
  const receiptText=receipt&&[commandLabel[receipt.kind]??receipt.kind,'图 v'+receipt.graphVersion,...receipt.nodeIds,receipt.reason].filter(Boolean).join(' · ');
  return <div className="pm-stream-note" data-pm-note={receipt?'receipt':e.kind}>
    <p className="mb-1 flex flex-wrap items-center gap-1 text-xs font-medium text-muted">{receipt&&<CheckCircle2 size={13} aria-hidden="true"/>}{label} · <time dateTime={e.at}>{formatClock(e.at)}</time></p>
    {receipt ? <Fold state={disclosure} title={receiptText}>
      <p className="mt-1 text-xs">操作来源：{receipt.actor==='pm'?'PM':'用户'}{receipt.reason&&' · '+receipt.reason}</p>
      <CopyText text={label+' · '+receiptText}/>
    </Fold>
      :reply?<AgentReply text={safeText??e.message} active={active}/>:<><p className="whitespace-pre-wrap text-xs">{safeReplyText(e.message)}</p><CopyText text={safeReplyText(e.message)}/></>}
  </div>;
}
function Row({row,active,fold}:{row:PmRow;active:boolean;fold:(key:string,initial?:boolean)=>Disclosure}){
  const key=rowKey(row);
  let body:ReactNode,type:string;
  if(row.kind==='activity'){
    const e=row.event;
    type=e.kind??'receipt';
    body=<Activity event={e} active={active} safeText={row.publicText} disclosure={fold(key+'/detail')}/>;
  }else{
    const entry=row.entry;type=entry.role;
    const legacy=entry.role==='orchestrator' && /^主 Agent 建议：([\s\S]*)\n服务端结果：([\s\S]+)$/.exec(entry.text);
    if(entry.id==='conv-goal')body=<Fold state={fold(key+'/goal')} variant="spec" title={<><FileText size={14}/>查看本次运行规格</>}>
      <MarkdownText text={entry.text}/><CopyText text={entry.text}/>
    </Fold>;
    else body=<>
      <ConversationEntryItem entry={{...entry,outputs:undefined,...(legacy&&{text:'服务端结果：'+legacy[2]})}}
        interruptLabel="打断拆解 · 按这句重来" outputsLabel="拆解过程"/>
      {legacy && <Fold state={fold(key+'/legacy')} title="查看当时的模型建议（非执行回执）"><AgentReply text={legacy[1]!}/></Fold>}
      {(entry.role==='user'||entry.role==='system')&&<CopyText text={entry.text}/>}
    </>;
  }
  return <li data-pm-row={type} data-pm-record={key}>{body}</li>;
}

export function PmTimeline({run,active=false}:{run:Pick<WorkflowRunDetail,'conversation'|'events'|'supervisorEnabled'|'flowMonitor'>;active?:boolean}) {
  const rows=useMemo(()=>pmTimeline(run.conversation,run.events),[run.conversation,run.events]);
  const reports=useMemo(()=>run.supervisorEnabled && !run.flowMonitor ? run.events.filter(e=>
    e.lifecycle==='node.completed'||e.lifecycle==='node.failed'||e.lifecycle==='node.interrupted'
  ).slice().sort((a,b)=>b.at.localeCompare(a.at)) : [],[run.events,run.supervisorEnabled,run.flowMonitor]);
  // Only optional evidence has disclosure state. Human messages and PM replies
  // are always visible, one physical record per stable journal key.
  const [custom,setCustom]=useState<Record<string,boolean>>({});
  const fold=(key:string,initial=false):Disclosure=>{
    const open=custom[key]??initial;
    return {open,toggle:()=>setCustom(old=>({...old,[key]:!open}))};
  };
  return <>
    {reports.length>0 && <li className="mb-2 rounded-xl border border-line bg-subtle px-3 py-2 text-xs">
      <details>
        <summary className="cursor-pointer leading-5">执行与审查回执 · {reports.length} 条
          <span className="block truncate text-muted">{reports[0]!.message}</span>
        </summary>
        <ol className="mt-2 max-h-64 overflow-y-auto workspace-scroll" tabIndex={0} aria-label="节点回执">
          {reports.map((e,i)=><li key={i} className="flex gap-2 border-t border-line py-2">
            <time className="shrink-0 text-muted">{formatClock(e.at)}</time>
            <span className={'[overflow-wrap:anywhere] '+(e.lifecycle==='node.failed'?'text-danger':'')}>{e.message}</span>
          </li>)}
        </ol>
      </details>
    </li>}
    {rows.map((row,i)=><Row key={rowKey(row)} row={row} active={active && i===rows.length-1} fold={fold}/>)}
  </>;
}
