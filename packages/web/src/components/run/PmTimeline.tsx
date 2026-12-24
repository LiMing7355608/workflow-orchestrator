import { ChevronRight, FileText } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { WorkflowEvent, WorkflowRunDetail } from '../../types/workflow';
import { pmTimeline, pmTurns, rowKey, safeReplyText, type PmGroup, type PmRow } from '../../lib/pm-timeline';
import { formatClock } from '../../lib/format';
import { commandLabel } from '../../lib/run-supervisor';
import { publicOutput } from '../../lib/live-run-output';
import { MarkdownText } from '../ui/MarkdownDocument';
import { AgentReply } from './AgentReply';
import { ConversationEntryItem } from './ConversationBubbles';
import { ToolEventRow } from './ToolEventRow';
import { publicToolRecord } from './event-display';

type Disclosure={open:boolean;toggle:()=>void};
function Fold({state,title,children,variant='item'}:{state:Disclosure;title:ReactNode;children:ReactNode;variant?:string}){
  return <details data-pm-fold={variant} className="pm-disclosure" open={state.open}>
    <summary onClick={e=>{e.preventDefault();state.toggle();}}><ChevronRight size={14} aria-hidden="true"/>{title}</summary>
    <div className="pm-fold-body">{children}</div>
  </details>;
}
function CopyText({text}:{text:string}){
  const [message,setMessage]=useState('');
  return <span className="inline-flex items-center gap-1 text-[11px] text-muted">
    <button type="button" className="min-h-6 text-accent" onClick={async()=>{
      try{await navigator.clipboard.writeText(text);setMessage('已复制');}catch{setMessage('请选中正文复制');}
    }}>复制正文</button><span role="status">{message}</span></span>;
}
function Activity({event:e,active,safeText,disclosure}:{event:WorkflowEvent;active:boolean;safeText?:string;disclosure:Disclosure}) {
  if(e.kind==='tool') return <ToolEventRow event={e} bordered disclosure={disclosure}/>;
  const receipt=e.supervisorReceipt;
  const reply=publicOutput(e);
  const label=receipt?'服务端已执行':e.kind==='error'?'调用失败':e.kind==='usage'?'用量记录':!reply?'运行状态':
    e.kind==='summary'?'模型公开摘要（非执行回执）':'模型公开输出（非执行回执）';
  const receiptText=receipt&&[commandLabel[receipt.kind]??receipt.kind,'图 v'+receipt.graphVersion,...receipt.nodeIds,receipt.reason].filter(Boolean).join(' · ');
  return <div>
    <p className="mb-1 text-xs font-semibold text-muted">{label} · <time dateTime={e.at}>{formatClock(e.at)}</time></p>
    {receipt ? <Fold state={disclosure} title={receiptText}>
      <p className="mt-1 text-xs">操作来源：{receipt.actor==='pm'?'PM':'用户'}{receipt.reason&&' · '+receipt.reason}</p>
      <CopyText text={label+' · '+receiptText}/>
    </Fold>
      :reply?<AgentReply text={safeText??e.message} active={active}/>:<><p className="whitespace-pre-wrap text-xs">{safeReplyText(e.message)}</p><CopyText text={safeReplyText(e.message)}/></>}
  </div>;
}
function Row({row,active,fold}:{row:PmRow;active:boolean;fold:(key:string,initial?:boolean)=>Disclosure}){
  const key=rowKey(row);
  let body:ReactNode,preview='',type:string;
  if(row.kind==='activity'){
    const e=row.event;
    type=e.kind??'receipt';
    preview=publicOutput(e)?(row.publicText??safeReplyText(e.message)):'';
    body=<Activity event={e} active={active} safeText={row.publicText} disclosure={fold(key+'/detail')}/>;
  }else{
    const entry=row.entry;type=entry.role;
    const legacy=entry.role==='orchestrator' && /^主 Agent 建议：([\s\S]*)\n服务端结果：([\s\S]+)$/.exec(entry.text);
    preview=(entry.role==='orchestrator'||entry.role==='agent')?safeReplyText(entry.text):entry.text;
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
  const long=row.kind==='chat'&&row.entry.id==='conv-goal'?false:preview.length>600 || preview.split('\n').length>10;
  const d=fold(key+'/text');
  return <li data-pm-row={type} data-pm-record={key}>{long?<Fold state={d} variant="long"
    title={<><span>{d.open?'收起':'展开全文'}</span><span className="pm-summary-preview">{preview.slice(0,90)}</span></>}>{body}</Fold>:body}</li>;
}
function groupTitle(group:PmGroup){
  if(group.kind==='repeat')return '重复回复 · '+group.rows.length+' 条';
  const events=group.rows.flatMap(row=>row.kind==='activity'?[row.event]:[]);
  const phases=events.map(e=>publicToolRecord(e).phase);
  const counts=[['tool_completed','成功'],['tool_failed','失败'],['tool_started','开始'],['tool','未报告结果']]
    .map(([phase,label])=>{const n=phases.filter(p=>p===phase).length;return n?label+' '+n:'';}).filter(Boolean);
  return '工具记录 · '+events.length+' 条（'+counts.join('，')+'）';
}

export function PmTimeline({run,active=false,readingHistory=false}:{run:Pick<WorkflowRunDetail,'conversation'|'events'|'supervisorEnabled'>;active?:boolean;readingHistory?:boolean}) {
  const rows=useMemo(()=>pmTimeline(run.conversation,run.events),[run.conversation,run.events]);
  const reports=useMemo(()=>run.supervisorEnabled ? run.events.filter(e=>
    e.lifecycle==='node.completed'||e.lifecycle==='node.failed'||e.lifecycle==='node.interrupted'
  ).slice().sort((a,b)=>b.at.localeCompare(a.at)) : [],[run.events,run.supervisorEnabled]);
  const turns=useMemo(()=>pmTurns(rows),[rows]);
  // When a new user turn arrives, don't snap shut a reader's previously
  // expanded latest turn and move their viewport underneath them.
  const latest=turns.at(-1)?.key;
  const [readingTurn,setReadingTurn]=useState(latest);
  useEffect(()=>{if(!readingHistory)setReadingTurn(latest);},[latest,readingHistory]);
  const [all,setAll]=useState<boolean>();
  const [custom,setCustom]=useState<Record<string,boolean>>({});
  const every=(state:boolean)=>{setAll(state);setCustom({});};
  const fold=(key:string,initial=false):Disclosure=>{
    const open=custom[key]??all??initial;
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
    {rows.length>0&&<li className="pm-history-tools">
      <span data-pm-count={rows.length}>公开记录 {rows.length} 条 · {turns.length} 回合</span>
      <button type="button" onClick={()=>every(true)}>全部展开</button><button type="button" onClick={()=>every(false)}>全部折叠</button>
    </li>}
    {turns.map((turn,index)=>{
      const last=index===turns.length-1;
      const first=turn.groups[0]!.rows[0]!;
      const stamp=first.kind==='chat'?first.entry.at:first.event.at;
      const preview=first.kind==='chat'&&first.entry.role==='user'&&first.entry.id!=='conv-goal'?first.entry.text.slice(0,60):'';
      return <li key={turn.key}><Fold state={fold('turn/'+turn.key,last || (readingHistory&&readingTurn===turn.key))} variant="turn"
        title={<><strong>回合 {index+1}</strong><time dateTime={stamp}>{formatClock(stamp)}</time><span>{turn.count} 条{last&&active?' · 进行中':''}</span>
          {preview&&<span className="pm-summary-preview">{preview}</span>}</>}>
        <ul className="space-y-2">{turn.groups.map(group=>{
          const key=rowKey(group.rows[0]!);
          const children=group.rows.map(row=><Row key={rowKey(row)} row={row} active={active&&row===rows.at(-1)} fold={fold}/>);
          return group.rows.length===1?children:<li key={'group/'+key}><Fold state={fold('group/'+key)} variant={group.kind}
            title={groupTitle(group)}><ul className="space-y-2">{children}</ul></Fold></li>;
        })}</ul>
      </Fold></li>;
    })}
    {run.supervisorEnabled&&!rows.some(r=>r.kind==='activity'&&r.event.kind==='tool')&&
      <li data-pm-tool-empty className="text-xs text-muted">尚无已记录的 PM 工具调用。模型回复不代表工具执行或任务图已变更。</li>}
  </>;
}
