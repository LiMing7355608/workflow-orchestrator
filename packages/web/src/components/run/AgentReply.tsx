import { Copy } from 'lucide-react';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { customerReply, readableCopy } from '../../lib/customer-reply';
import type { WorkflowRunDetail } from '../../types/workflow';
import { ReadableReply } from '../ui/ReadableReply';

const NodeNames=createContext<ReadonlyMap<string,string>>(new Map());
export function ReplyScope({run,children}:{run:WorkflowRunDetail;children:ReactNode}){
  const names=useMemo(()=>{
    const map=new Map(run.nodes.map(n=>[n.id,n.title]));
    // During planning the confirmed DAG is still empty. A previously published plan
    // can already supply task titles; never invent a name when neither source has it.
    if(!map.size){
      const saved=run.events.filter(e=>e.kind==='result' && e.message.includes('"nodes"')).slice(-4);
      for(const e of saved)try{
        const p=JSON.parse(e.message.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,'').replace(/\s*\x60\x60\x60$/,''));const nodes=p?.nodes??p?.dag?.nodes;
        if(Array.isArray(nodes)) for(const n of nodes)if(n && typeof n.id==='string' && typeof n.title==='string')map.set(n.id,n.title);
      }catch{/* Incomplete streamed plan is not a title source. */}
    }
    return map;
  },[run.nodes,run.events]);
  return <NodeNames.Provider value={names}>{children}</NodeNames.Provider>;
}
export function AgentReply({ text, active = false, action }: { text: string; active?: boolean; action?: ReactNode }) {
  const doc=useMemo(()=>customerReply(text),[text]);const names=useContext(NodeNames);
  const [copy,setCopy]=useState<'idle'|'done'|'failed'>('idle');
  const nodeName=(id:string)=>names.get(id)||id;
  if(!doc.structured && !doc.summary)return null;
  if(doc.incomplete)return <p className="text-xs text-muted">{active?'正在接收结构化回复…':'这段结构化消息未完整保存，无法还原审查结论。'}</p>;
  return <article aria-label={doc.title || '模型回复'} data-agent-reply={doc.structured ? 'structured' : 'plain'} className="min-w-0 space-y-2 rounded-xl border border-line bg-surface px-3.5 py-3 text-sm">
    {doc.title && <h4 className="font-semibold text-ink">{doc.title}{doc.verdict && ' · '+doc.verdict}</h4>}
    {doc.summary && <ReadableReply text={doc.summary} previewAt={Infinity}/>}
    {doc.sections.map((s,section)=><section key={section} aria-label={s.label} className="space-y-1">
      <h5 className="font-semibold text-ink">{s.label}（{s.items.length}）</h5>
      <ol className="space-y-2 border-l-2 border-line pl-3">{s.items.map((item,i)=><li key={i}>
        <ReadableReply text={(i+1)+'. '+item.text} previewAt={Infinity}/>
        {item.action && <div className="mt-1 text-xs"><b>建议：</b><ReadableReply text={item.action} previewAt={Infinity}/></div>}
        {item.nodeIds.length>0 && <p className="mt-1 text-xs text-muted">涉及任务：{item.nodeIds.map(nodeName).join('、')}</p>}
      </li>)}</ol></section>)}
    <footer className="flex flex-wrap items-center justify-end gap-2 text-[11px] text-muted">
      <span role="status">{copy==='done'?'已复制':copy==='failed'?'请选中正文复制':''}</span>
      <button type="button" className="inline-flex min-h-6 items-center gap-1.5 text-accent" onClick={async()=>{try{await navigator.clipboard.writeText(readableCopy(doc,nodeName));setCopy('done');}catch{setCopy('failed');}}}>
        <Copy aria-hidden="true" size={13} />复制正文
      </button>
      {action}
    </footer>
  </article>;
}
