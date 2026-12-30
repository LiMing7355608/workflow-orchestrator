import { Activity, ChevronDown } from 'lucide-react';
import { useId, useState, useSyncExternalStore } from 'react';
import { getRunEventConnection, watchRunEventConnection } from '../../lib/api';
import { formatClock } from '../../lib/format';
import type { FlowEntry, WorkflowRunDetail } from '../../types/workflow';
import './pm-flow-bar.css';

type Feed=NonNullable<WorkflowRunDetail['flowMonitor']>;
type StatusRun=Pick<WorkflowRunDetail,'status'|'nodes'|'nodeCount'|'supervisorAwaitingConfirmation'|'planDraft'>;
type Level=FlowEntry['level'];

export function flowStatus(run:StatusRun, entries:Feed['entries']){
  const finished=run.nodes.filter(n=>n.status==='completed').length;
  const terminal=run.status==='completed'||run.status==='paused';
  const active=terminal?[]:run.nodes.filter(n=>n.status==='running');
  const latest=entries.at(-1),failed=run.nodes.find(n=>n.status==='failed');
  const blocked=run.nodes.find(n=>n.status==='waiting_approval');
  const current=active.find(n=>n.id===latest?.nodeId)??active[0];
  let label:string, title:string|undefined, level:Level;
  if(run.status==='completed'){label='已完成';level='good';}
  else if(run.status==='paused'){label='已暂停';level='neutral';}
  else if(run.status==='failed'){label='执行失败';title=latest?.title;level='error';}
  else if(current){
    const publication=latest?.nodeId===current.id&&latest.type==='node.published';
    label=publication?latest.label:'执行中';title=current.title;level='live';
  }else if(failed){label='执行失败';title=failed.title;level='error';}
  else if(run.status==='waiting_for_boss'||blocked){
    label=run.supervisorAwaitingConfirmation?'待确认交付':'待审批';title=blocked?.title;level='attention';
  }else if(run.planDraft){label='待确认草案';level='attention';}
  else if(latest&&latest.type!=='node.started'&&(!latest.nodeId||!['node.completed','node.published'].includes(latest.type)||
    run.nodes.some(n=>n.id===latest.nodeId&&n.status==='completed'))){label=latest.label;title=latest.title;level=latest.level;}
  else{label=run.status==='draft'?'等待规划':'等待执行';level='neutral';}
  return {label,title,level,active,finished};
}

/** This row lives outside the chat scroller. Updates replace text in place; the
 * details are opt-in, not PM turns, unread notifications or a second live feed. */
export function PmFlowBar({run}:{run:WorkflowRunDetail}){
  const [open,setOpen]=useState(false),listId=useId();
  const link=useSyncExternalStore(watchRunEventConnection,getRunEventConnection,()=> 'idle' as const);
  const reconnecting=link==='reconnecting';
  const monitor=run.flowMonitor;
  if(!run.supervisorEnabled||!monitor)return null;
  const {entries,legacy}=monitor,state=flowStatus(run,entries);
  return <section className="pm-flow" data-pm-flow-bar="" aria-label="流程监控">
    <button type="button" className="pm-flow-toggle" aria-expanded={open} aria-controls={listId}
      aria-label={open?'收起流程日志':'展开流程日志'} onClick={()=>setOpen(value=>!value)}>
      <Activity aria-hidden="true" size={15} className="pm-flow-icon"/>
      <span className="pm-flow-name">流程</span>
      <span className="pm-flow-dot" data-level={reconnecting?'neutral':state.level} aria-hidden="true"/>
      <span className="pm-flow-label" data-pm-flow-current="" title={state.label}>{state.label}</span>
      {state.title&&<span className="pm-flow-title" title={state.title}>{state.title}</span>}
      <span className="pm-flow-numbers">{reconnecting&&<span>重连中</span>}{state.active.length>1&&<span>{state.active.length} 项并行</span>}
        {run.nodeCount>0&&<span aria-label={'已完成 '+state.finished+'，共 '+run.nodeCount+' 项'}>{state.finished}/{run.nodeCount}</span>}
      </span>
      <ChevronDown aria-hidden="true" size={14} className={'pm-flow-chevron'+(open?' open':'')}/>
    </button>
    <div id={listId} hidden={!open} className="pm-flow-detail workspace-scroll">
      {open&&<>
        {state.active.length>1&&<div className="pm-flow-parallel" aria-label="并行节点">{state.active.map(n=><span key={n.id}>{n.title}</span>)}</div>}
        <div className="pm-flow-log-title">流程日志 <span>{entries.length}</span></div>
        {entries.length===0?<p className="pm-flow-empty">尚无运行事件</p>:
          <ol aria-label="流程日志">{entries.slice().reverse().map(e=><li key={e.id} data-pm-flow-event={e.type}>
            <time dateTime={e.at}>{formatClock(e.at)}</time><i className="pm-flow-dot" data-level={e.level} aria-hidden="true"/>
            <div><span>{[e.title,e.label].filter(Boolean).join(' · ')}</span>
              {e.detail&&<small>{e.detail}</small>}</div></li>)}</ol>}
        {legacy.length>0&&<details className="pm-flow-legacy"><summary>历史监控原文 · {legacy.length} 条</summary>
          <ol aria-label="历史监控原文">{legacy.slice().reverse().map(m=><li key={m.id}><time dateTime={m.at}>{formatClock(m.at)}</time><span>{m.text}</span></li>)}</ol>
        </details>}
      </>}
    </div>
  </section>;
}
