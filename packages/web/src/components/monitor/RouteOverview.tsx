import { useEffect, useRef, useState } from 'react';
import type { AgentInterval, TokenUsageView } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { AgentAvatar } from '../agents/AgentIdentity';
import { monitorStatus } from './monitor-data';
import { modelSummary } from '../../lib/node-model';
import { cardUsage } from './MonitorAgents';
import { MonitorOutlets } from './MonitorOutlets';
import { memberLabel, type MonitorAgent, type MonitorTask } from './monitor-data';
import './route-overview.css';

export function RouteOverview({followEnabled,agents,tasks,usage,run,planner,onAgent,onTask,onDelivery}:{
  followEnabled:boolean; agents:MonitorAgent[]; tasks:MonitorTask[]; usage?:TokenUsageView;run:WorkflowRunDetail; planner?:AgentInterval;
  onAgent:(a:MonitorAgent)=>void;onTask:(t:MonitorTask)=>void;onDelivery:(kind:'files'|'reports')=>void;
}) {
  const [hover,setHover]=useState<string>();
  const rows=new Map(usage?.rows.map(row=>[row.id,row] as const));
  const positions=new Map(tasks.map((task,i)=>[task.id,i]));
  const owner=new Map(agents.flatMap(agent=>agent.tasks.map(task=>[task.id,agent] as const)));
  const center=(agent:MonitorAgent)=>positions.get(agent.tasks[Math.floor(agent.tasks.length/2)]?.id??'')??tasks.length;
  const ordered=[...agents].sort((a,b)=>center(a)-center(b));
  const pm=planner??run.coordinator;
  const team = useRef<HTMLDivElement>(null);
  const schedule = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [index, setIndex] = useState(0);
  const running = tasks.filter(t => t.state === 'running');
  const active = running[index % running.length]?.id;
  const member = active && owner.get(active)?.id;
  const follow = followEnabled && !paused && !!active;
  useEffect(() => {
    if (!follow || running.length < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => setIndex(i => i + 1), 6500);
    return () => clearInterval(timer);
  }, [follow, running.length]);
  useEffect(() => {
    if (!follow) return;
    const centerRow = (panel: HTMLElement | null) => {
      const row = panel?.querySelector<HTMLElement>('[data-spotlight=true]');
      if (!panel || !row) return;
      const delta = row.getBoundingClientRect().top - panel.getBoundingClientRect().top;
      panel.scrollTo({top:panel.scrollTop + delta + (row.offsetHeight - panel.clientHeight)/2,
        behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
    };
    centerRow(team.current);
    centerRow(schedule.current);
  }, [follow, active, member, agents.length, tasks.length]);
  const stop = () => { if (followEnabled) setPaused(true); };
  const manual = {onWheel:stop, onTouchStart:stop, onPointerDown:stop, onKeyDown:stop};
  const focus=(id?:string)=>({onMouseEnter:()=>setHover(id),onMouseLeave:()=>setHover(undefined),
    onFocus:()=>setHover(id),onBlur:()=>setHover(undefined),'data-muted':Boolean(hover && id!==hover)});
  return <>
    <section className="route-team" aria-label="执行成员">
      <h3>执行成员 · {agents.length}</h3>
      <div ref={team} className="route-wheel" {...manual}>
      {ordered.map(a=><button key={a.id} type="button" className="monitor-agent-card route-worker" data-agent-port={a.id} data-spotlight={follow && member===a.id}
        data-brand={a.brand} data-state={a.state} {...focus(a.id)} onClick={()=>onAgent(a)}
        title={[memberLabel(a),...a.tasks.map(t=>t.title)].join(' · ')}>
        <AgentAvatar agentId={a.agentId??''} src={a.logo} label={a.label}/>
        <span><strong>{a.roleLabel||a.label}</strong><small>{a.reasoning ? modelSummary(a) : a.model || a.label}</small></span>
        <span><b><span className="route-count">{a.tasks.length} 项</span><span className="route-state">{monitorStatus[a.state]}</span></b><small>{a.calls.length?cardUsage(a.calls,rows):a.tasks.length+' 项任务'}</small></span>
        {a.tasks.map((t,i)=><span key={t.id} data-flow-row={'task:'+t.id} data-state={t.state} className="route-origin"
          style={{top:((i+1)/(a.tasks.length+1)*100)+'%'}}>
          <i className="monitor-port monitor-port-source" data-flow-start={'task:'+t.id}/>
        </span>)}
      </button>)}
      </div>
    </section>
    <section className="monitor-coordinator route-schedule" aria-label="编排调度">
      <h3 title={run.title}>编排调度 · {pm?.agentLabel??'主 Agent'} <small>{pm?.model}</small>
        {followEnabled && running.length>0 && <button type="button" className="route-follow"
          aria-pressed={!paused} onClick={()=>setPaused(!paused)}>{paused?'恢复跟随':'暂停跟随'}</button>}
      </h3>
      <div ref={schedule} className="route-wheel" {...manual}>
      {tasks.map((t,i)=>{
        const a=owner.get(t.id);
        return <button type="button" key={t.id} className="route-step" data-spotlight={follow && active===t.id} data-flow-row={'task:'+t.id} data-task-state={t.state}
          data-brand={a?.brand} data-state={t.state} {...focus(a?.id)} onClick={()=>onTask(t)}
          title={[t.title,a?memberLabel(a):t.agentLabel,t.statusLabel].join(' · ')}>
          {a&&<i className="monitor-port monitor-port-target" data-flow-end={'task:'+t.id}/>}
          <small>{String(i+1).padStart(2,'0')}</small><span>{t.title}</span><b>{t.statusLabel}</b>
        </button>;
      })}
      </div>
      <MonitorOutlets onOpen={onDelivery}/>
    </section>
  </>;
}
