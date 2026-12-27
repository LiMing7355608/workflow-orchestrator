import { useState } from 'react';
import type { AgentInterval, TokenUsageView } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { AgentAvatar } from '../agents/AgentIdentity';
import { modelSummary } from '../../lib/node-model';
import { cardUsage } from './MonitorAgents';
import { MonitorOutlets } from './MonitorOutlets';
import { memberLabel, type MonitorAgent, type MonitorTask } from './monitor-data';
import './route-overview.css';

export function RouteOverview({agents,tasks,usage,run,planner,onAgent,onTask,onDelivery}:{
  agents:MonitorAgent[]; tasks:MonitorTask[]; usage?:TokenUsageView;run:WorkflowRunDetail; planner?:AgentInterval;
  onAgent:(a:MonitorAgent)=>void;onTask:(t:MonitorTask)=>void;onDelivery:(kind:'files'|'reports')=>void;
}) {
  const [hover,setHover]=useState<string>();
  const rows=new Map(usage?.rows.map(row=>[row.id,row] as const));
  const positions=new Map(tasks.map((task,i)=>[task.id,i]));
  const owner=new Map(agents.flatMap(agent=>agent.tasks.map(task=>[task.id,agent] as const)));
  const center=(agent:MonitorAgent)=>positions.get(agent.tasks[Math.floor(agent.tasks.length/2)]?.id??'')??tasks.length;
  const ordered=[...agents].sort((a,b)=>center(a)-center(b));
  const pm=planner??run.coordinator;
  const focus=(id?:string)=>({onMouseEnter:()=>setHover(id),onMouseLeave:()=>setHover(undefined),
    onFocus:()=>setHover(id),onBlur:()=>setHover(undefined),'data-muted':Boolean(hover && id!==hover)});
  return <>
    <section className="route-team" aria-label="执行成员">
      <h3>执行成员 · {agents.length}</h3>
      {ordered.map(a=><button key={a.id} type="button" className="monitor-agent-card route-worker" data-agent-port={a.id}
        data-brand={a.brand} data-state={a.state} {...focus(a.id)} onClick={()=>onAgent(a)}
        title={[memberLabel(a),...a.tasks.map(t=>t.title)].join(' · ')}>
        <AgentAvatar agentId={a.agentId??''} src={a.logo} label={a.label}/>
        <span><strong>{a.roleLabel||a.label}</strong><small>{a.reasoning ? modelSummary(a) : a.model || a.label}</small></span>
        <span><b>{a.tasks.length} 项</b><small>{a.calls.length?cardUsage(a.calls,rows):a.stageLabel}</small></span>
        {a.tasks.map((t,i)=><span key={t.id} data-flow-row={'task:'+t.id} data-state={t.state} className="route-origin"
          style={{top:((i+1)/(a.tasks.length+1)*100)+'%'}}>
          <i className="monitor-port monitor-port-source" data-flow-start={'task:'+t.id}/>
        </span>)}
      </button>)}
    </section>
    <section className="monitor-coordinator route-schedule" aria-label="编排调度">
      <h3 title={run.title}>编排调度 · {pm?.agentLabel??'主 Agent'} <small>{pm?.model}</small></h3>
      {tasks.map((t,i)=>{
        const a=owner.get(t.id);
        return <button type="button" key={t.id} className="route-step" data-flow-row={'task:'+t.id} data-task-state={t.state}
          data-brand={a?.brand} data-state={t.state} {...focus(a?.id)} onClick={()=>onTask(t)}
          title={[t.title,a?memberLabel(a):t.agentLabel,t.statusLabel].join(' · ')}>
          {a&&<i className="monitor-port monitor-port-target" data-flow-end={'task:'+t.id}/>}
          <small>{String(i+1).padStart(2,'0')}</small><span>{t.title}</span><b>{t.statusLabel}</b>
        </button>;
      })}
      <MonitorOutlets onOpen={onDelivery}/>
    </section>
  </>;
}
