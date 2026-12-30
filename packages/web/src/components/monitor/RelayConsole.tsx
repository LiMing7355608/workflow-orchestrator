import { Activity, ArrowDownLeft, ArrowRight, ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, CircleDot, Focus, ListOrdered, Network, Pause, RadioTower, UsersRound } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { agentTone } from '../agents/AgentIdentity';
import { ClientSource, ModelMark, ModelDisplay } from '../agents/ModelIdentity';
import { modelConnection, modelPresentation } from '../../lib/model-presentation';
import type { MonitorState } from './monitor-data';
import { MonitorStatus } from './MonitorStatus';
import { MeetingAgenda } from '../meetings/MeetingAgenda';
import { leadJob, relayWindow, returnLabels, type RelayJob } from './relay-model';
import { RelayLinks, RelayPort } from './RelayLinks';
import './relay-console.css';

export interface RelayMember {
  id:string; role:string; client:string; agentId?:string; logo?:string; model?:string;
  state:MonitorState; label:string; effort?:string; meta?:string; open:()=>void;
}
interface RelayHub { title:string; client:string; model?:string; agentId?:string; logo?:string; open?:()=>void; }
interface RelayProps {
  members:RelayMember[]; jobs:RelayJob[]; hub:RelayHub; objective:string; context?:ReactNode;
  footer?:ReactNode; warning?:ReactNode; compact?:boolean; live:boolean; taskTitle?:string;
  renderExtra?:(job:RelayJob)=>ReactNode;
}
const motion=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export function RelayConsole({members,jobs,hub,objective,context,footer,warning,compact=false,live,taskTitle='任务',renderExtra}:RelayProps) {
  const root=useRef<HTMLDivElement>(null), wheel=useRef<HTMLDivElement>(null);
  const [phone,setPhone]=useState(false), [slots,setSlots]=useState(3);
  const [manual,setManual]=useState<string|null>(null);
  const [userJob,setUserJob]=useState<string|null>(null);
  const [autoJob,setAutoJob]=useState<string>();
  const nativeScroll=useRef(false),wheelFrame=useRef(0), wheelTimer=useRef(0);
  const memberIds=members.map(m=>m.id);
  const byMember=useMemo(()=>{const map=new Map<string,RelayJob[]>();for(const j of jobs){if(!j.owner)continue;
    const list=map.get(j.owner)??[];list.push(j);map.set(j.owner,list);}return map;},[jobs]);
  const rosterIds=new Set(memberIds);
  const candidates=jobs.filter(j=>j.owner && rosterIds.has(j.owner));
  const deskJob=jobs.find(j=>!j.owner && j.state==='running');
  const lead=leadJob(candidates,autoJob);
  useEffect(()=>{if(lead?.id!==autoJob)setAutoJob(lead?.id);},[lead?.id,autoJob]);
  const paused=manual!==null;
  const ownerId=(manual&&memberIds.includes(manual)?manual:lead?.owner)??members[0]?.id;
  const index=Math.max(0,members.findIndex(m=>m.id===ownerId));
  const current=members[index];
  const chosen = userJob && paused ? jobs.find(j=>j.id===userJob && j.owner===ownerId) : undefined;
  const focusJob=chosen??(!paused?(lead?.state==='running'?lead:deskJob??lead):undefined)??leadJob(byMember.get(ownerId??'')??[])??(!members.length?leadJob(jobs):undefined);
  const {from,seats}=relayWindow(members,index,slots);
  // A member may be waiting for today’s next assignment while its last finished
  // task has returned. Keep those IDs/titles separate on both ends of the wire.
  const shown=seats.map(m=>{
    const group=byMember.get(m.id)??[];
    const j=m.id===ownerId&&focusJob?.owner===m.id?focusJob:leadJob(group);
    const back=j?.evidence.returned?j:group.filter(t=>t.evidence.returned).reduce<RelayJob|undefined>((v,t)=>
      !v||(t.evidence.at??'')>(v.evidence.at??'')?t:v,undefined);
    return {m,j,back};
  });
  const primaryReceipt=shown.find(s=>s.m.id===ownerId)?.back;
  const rosterKey=JSON.stringify(memberIds);
  const wireKey=JSON.stringify([compact,phone,focusJob?.id,ownerId,primaryReceipt?.id,live,shown.map(({m,j,back})=>
    [m.id,j?.id,j?.state,j?.evidence.sent,back?.id,back?.evidence.returned])]);
  const done=jobs.filter(j=>j.state==='completed').length;
  const running=jobs.filter(j=>j.state==='running').length;
  const waiting=jobs.filter(j=>j.state==='waiting'||j.state==='pending').length;
  useEffect(()=>{
    const el=root.current;if(!el)return;
    const update=()=>{const w=el.getBoundingClientRect().width;
      setPhone(w<710);setSlots(w>=1120&&window.innerHeight>=730?4:3);};
    const ro=new ResizeObserver(update);ro.observe(el);window.addEventListener('resize',update);update();
    return()=>{ro.disconnect();window.removeEventListener('resize',update);};
  },[]);
  function pickMember(id:string,job?:string) {
    nativeScroll.current=false;setManual(id);setUserJob(job??null);
  }
  function pause() {if(ownerId){setManual(ownerId);setUserJob(focusJob?.id??null);}}
  function resume() {nativeScroll.current=false;setUserJob(null);setManual(null);}
  function browse(delta:number){const next=members[(members.length+index+delta)%members.length];if(next)pickMember(next.id);}
  function keys(ev:KeyboardEvent<HTMLDivElement>){
    if(!['ArrowDown','ArrowUp','Home','End','PageDown','PageUp'].includes(ev.key)||!members.length)return;
    ev.preventDefault(); const next=ev.key==='Home'?0:ev.key==='End'?members.length-1:
      Math.max(0,Math.min(members.length-1,index+({'ArrowDown':1,'ArrowUp':-1,'PageDown':slots,'PageUp':-slots}[ev.key]??0)));
    pickMember(members[next]!.id);
    if(ev.target!==ev.currentTarget) wheel.current?.querySelectorAll<HTMLButtonElement>('.relay-worker')[next]?.focus({preventScroll:true});
  }
  // The picker uses real native scrolling and snap points. Only an actual wheel,
  // drag, or key sets the manual latch; programmatic handoffs never pause themselves.
  function paintWheel() {
    wheelFrame.current=0;
    const list=wheel.current;if(!list)return;
    const center=list.scrollTop+list.clientHeight/2;
    let nearest:HTMLElement|undefined, min=Infinity;
    for(const r of list.querySelectorAll<HTMLElement>('.relay-worker')){
      const delta=(r.offsetTop+r.offsetHeight/2)-center, dist=Math.min(1,Math.abs(delta)/(list.clientHeight*.57||1));
      r.style.setProperty('--depth',dist.toFixed(3));
      r.style.setProperty('--tilt',(delta<0?dist:-dist).toFixed(3));
      if(Math.abs(delta)<min){min=Math.abs(delta);nearest=r;}
    }
    if(nativeScroll.current&&nearest?.dataset.member){setManual(nearest.dataset.member);setUserJob(null);}
  }
  function schedulePaint(){if(!wheelFrame.current)wheelFrame.current=requestAnimationFrame(paintWheel);}
  useEffect(()=>{const list=wheel.current;if(!list)return;const el=list.querySelector<HTMLElement>('[data-centered=true]');
    const rows=list.querySelectorAll<HTMLElement>('.relay-worker');
    const arrange=()=>{
      list.style.setProperty('--lead-space',Math.max(6,(list.clientHeight-(rows[0]?.offsetHeight??0))/2)+'px');
      list.style.setProperty('--tail-space',Math.max(6,(list.clientHeight-(rows[rows.length-1]?.offsetHeight??0))/2)+'px');
      if(el&&!nativeScroll.current){list.scrollTo({top:el.offsetTop+(el.offsetHeight-list.clientHeight)/2,
        behavior:motion()?'instant':'smooth'});}
      schedulePaint();
    };
    const ro=new ResizeObserver(arrange);ro.observe(list);if(rows[0])ro.observe(rows[0]);if(rows.length>1)ro.observe(rows[rows.length-1]!);
    arrange();return()=>ro.disconnect();
  },[ownerId,rosterKey,phone,compact]);
  useEffect(()=>()=>{cancelAnimationFrame(wheelFrame.current);clearTimeout(wheelTimer.current);},[]);
  useEffect(()=>{
    const list=wheel.current;if(!list)return;
    let lastWrap=-Infinity;
    const loop=(e:WheelEvent)=>{if(members.length<4||Math.abs(e.deltaY)<4||e.ctrlKey||e.shiftKey)return;
      if(performance.now()-lastWrap<280){e.preventDefault();return;}
      const atFirst=list.scrollTop<=1 && e.deltaY<0, atLast=list.scrollTop+list.clientHeight>=list.scrollHeight-1 && e.deltaY>0;
      if(!atFirst&&!atLast)return;e.preventDefault();lastWrap=performance.now();nativeScroll.current=false;pickMember((atFirst?members.at(-1):members[0])!.id);
    };
    list.addEventListener('wheel',loop,{passive:false});return()=>list.removeEventListener('wheel',loop);
  },[rosterKey]);
  const rightWheel=(delta:number)=>{if(Math.abs(delta)<10||wheelTimer.current)return;
    browse(delta>0?1:-1);wheelTimer.current=window.setTimeout(()=>{wheelTimer.current=0;},230);};
  const face=(m:RelayMember,i:number)=>(<span className="relay-worker-face agent-brand-surface" data-agent-tone={agentTone(m.agentId)}>
            <span className="relay-rank">{String(i+1).padStart(2,'0')}</span><ModelMark raw={m.model}/>
            <span className="relay-person"><strong>{m.role}</strong><ModelDisplay raw={m.model} className="route-model model-name-label"/><span className="relay-worker-state"><MonitorStatus state={m.state} label={m.label}/>{m.effort&&<small>{m.effort}</small>}</span><ClientSource className="relay-model-source" prefix="来源 · " agentId={m.agentId} label={modelConnection(m.model,m.client)} /></span>
          </span>);
  // End caps show actual neighboring people, not blank space or extra members.
  // Their single accessible, focusable control remains the canonical roster row.
  const rim=(side:'first'|'last')=>members.length<4?null:<span aria-hidden="true" className={'relay-wheel-rim '+side}>
    {(side==='first'?members.slice(-2):members.slice(0,2)).map(m=><span key={m.id} className="relay-rim-person" onPointerDown={e=>{if(e.button===0)pickMember(m.id);}}>{face(m,memberIds.indexOf(m.id))}</span>)}
  </span>;
  const roster=<section className="relay-roster route-team" key="roster" aria-label="执行成员">
    <div className="relay-heading"><span><UsersRound/>执行成员</span><small>{members.length} 位</small></div>
    <div className="relay-wheel-wrap"><div className="relay-wheel route-wheel" tabIndex={0} role="region" aria-label="成员滚轮，用上下方向键选择"
      ref={wheel} onKeyDown={keys} onWheel={e=>{if(!e.nativeEvent.defaultPrevented){nativeScroll.current=true;pause();}}} onTouchStart={()=>{nativeScroll.current=true;pause();}}
      onPointerDown={ev=>{if(ev.pointerType==='touch')nativeScroll.current=true;}} onScroll={schedulePaint}>
      <div aria-hidden="true" className="relay-pad first">{rim('first')}</div>
      {members.map((m,i)=>{
        const model=modelPresentation(m.model);
        const label=[m.role,model.name,modelConnection(m.model,m.client),model.raw,m.effort,m.label,m.meta].filter(Boolean).join(' · ');
        return <button key={m.id} type="button" className="relay-worker route-worker" data-member={m.id}
          data-centered={m.id===ownerId} aria-pressed={m.id===ownerId} aria-label={label} title={label}
          onClick={()=>pickMember(m.id)} onFocus={ev=>{if(ev.currentTarget.matches(':focus-visible'))pickMember(m.id);}}>
          {face(m,i)}
          {m.id===ownerId&&primaryReceipt&&<RelayPort id={primaryReceipt.id} direction="receipt" end="from"/>}
        </button>;
      })}
      <div aria-hidden="true" className="relay-pad last">{rim('last')}</div>
    </div></div>
    <div className="relay-wheel-nav"><button type="button" aria-label="上一位成员" disabled={members.length<2} onClick={()=>browse(-1)}><ChevronLeft/></button>
      <span>{members.length?index+1:0} / {members.length}</span><button type="button" aria-label="下一位成员" disabled={members.length<2} onClick={()=>browse(1)}><ChevronRight/></button></div>
  </section>;
  const pmIcon=<span className="relay-hub-sigil"><Network/></span>;
  const hubCard=<section className="relay-core route-schedule" key="hub" aria-label="编排调度">
    <div className="relay-heading"><span><RadioTower/>{hub.title}</span><span className="relay-live" data-live={live}><i/>{live?'实时':'记录'}</span></div>
    <article className="relay-hub">
      <div className="relay-hub-top">
        {pmIcon}<div className="route-coordinator-caption"><span className="relay-kicker">{hub.title}</span>
        <strong><ModelDisplay raw={hub.model}/></strong><ClientSource className="model-route-label" agentId={hub.agentId} label={modelConnection(hub.model,hub.client)} /></div>
        {hub.open?<button type="button" className="relay-open" aria-label={hub.title+'详情'} title={modelPresentation(hub.model).title} onClick={hub.open}><ModelMark raw={hub.model} className="model-mark-large"/><ArrowUpRight/></button>:
          <ModelMark raw={hub.model} className="model-mark-large"/>}
      </div>
      {taskTitle === '发言' ? <div className="relay-objective-brief"><MeetingAgenda agenda={objective} /></div> :
        <div className="relay-objective"><small>运行目标</small><h3>{objective || '未记录目标'}</h3></div>}
      <div className="relay-counts"><span><strong>{done}</strong>已完成</span><span><strong>{running}</strong>进行中</span><span><strong>{waiting}</strong>待处理</span></div>
      <div aria-label={'已完成 '+done+' / '+jobs.length} className="relay-progress"><i style={{width:(jobs.length?done/jobs.length*100:0)+'%'}}/></div>
      {focusJob?<button type="button" className="relay-focus" onClick={focusJob.onOpen} data-focus-job={focusJob.id}>
        <span><CircleDot/>{paused?'正在查看':focusJob.state==='running'?'当前'+taskTitle:'队列焦点'}<ArrowUpRight/></span>
        <strong>{focusJob.title}</strong><small>{current&&focusJob.owner===current.id?current.role+' · ':''}{focusJob.label}</small>
      </button>:<p className="relay-empty">等待{taskTitle}记录</p>}
      {warning}{context&&<div className="relay-context">{context}</div>}
      {footer&&<div className="relay-footer">{footer}</div>}
      {primaryReceipt&&<RelayPort id={primaryReceipt.id} direction="receipt" end="to" y={54}/>}
      {shown.map(({m,j,back},i)=>j&&<span key={m.id} data-relay-live={live&&j.state==='running'}>
        {j.evidence.sent&&<RelayPort id={j.id} direction="dispatch" end="from" y={18+(i+.33)*64/shown.length}/>}
        {back&&<RelayPort id={back.id} direction="return" end="to" y={18+(i+.65)*64/shown.length}/>}
      </span>)}
    </article>
    <div className="relay-flow-key" aria-label="连线方向"><span><ArrowRight/>编排派发</span><span><ArrowDownLeft/>成员回传</span></div>
  </section>;
  return <><div ref={root} className="relay-board" data-density={compact?'compact':'normal'} data-follow={!paused} data-active-member={ownerId}>
    <RelayLinks root={root} signature={wireKey}/>
    {phone?<>{hubCard}{roster}</>:<>{roster}{hubCard}</>}
    <section className="relay-contacts" aria-label="对接成员">
      <div className="relay-heading"><span><Activity/>对接席</span><small>{members.length?(from+1)+'–'+(from+seats.length)+' / '+members.length:'0 位'}</small></div>
      <div className="relay-seats" onWheel={e=>rightWheel(e.deltaY)}>
        {shown.map(({m,j,back})=><article className="relay-contact" data-active={m.id===ownerId} data-seat={m.id} data-relay-live={live&&j?.state==='running'} key={m.id}>
          <button type="button" className="relay-contact-open" onClick={m.open} title={[m.role,modelConnection(m.model,m.client),modelPresentation(m.model).title].join(' · ')}>
            <ModelMark raw={m.model}/><span className="relay-contact-identity"><strong>{m.role}</strong><ModelDisplay raw={m.model}/></span><ArrowUpRight/>
          </button>
          {j?<button type="button" className="relay-contact-job" onClick={j.onOpen}><span>{j.title}</span><MonitorStatus state={j.state} label={j.label}/></button>:
            <small className="relay-contact-job">尚无{taskTitle}记录</small>}
          <div className="relay-receipts">{j?.evidence.sent&&<span className="relay-issued"><ArrowRight/>已派发</span>}
            {back?.evidence.returned&&<span className="relay-return" title={back.title}><ArrowDownLeft/>{back.id===j?.id?returnLabels[back.evidence.returned]:'上次回执：'+back.title}</span>}
            {!j?.evidence.sent&&<span className="relay-neutral">{back?'本项未见派发记录':'暂无派发记录'}</span>}
          </div>
          <div className="relay-model-source relay-contact-source"><ClientSource prefix="来源 · " agentId={m.agentId} label={modelConnection(m.model,m.client)} /></div>
          {j&&renderExtra?.(j)}
          {j?.evidence.sent&&<RelayPort id={j.id} direction="dispatch" end="to" y={41}/>}
          {back&&<span data-relay-live={live&&back.evidence.returned==='progress'}><RelayPort id={back.id} direction="return" end="from" y={67}/></span>}
        </article>)}
      </div>
      <div className="relay-contact-controls"><button type="button" className="route-follow" aria-pressed={!paused} onClick={paused?resume:pause}>
        {paused?<Focus/>:<Pause/>}{paused?'恢复跟随':'暂停跟随'}</button><span>随任务切换</span></div>
    </section>
  </div>
  <details className="relay-queue"><summary><ListOrdered/>{taskTitle==='发言'?'发言记录':'完整任务队列'}<small>{jobs.length} 项</small><ChevronDown/></summary>
    <div>{jobs.map((j,i)=><div key={j.id}><button type="button" className="route-step" onClick={j.onOpen} title={j.title}>
      <small>{String(i+1).padStart(2,'0')}</small><strong>{j.title}</strong><MonitorStatus state={j.state} label={j.label}/></button>
      {renderExtra?.(j)}</div>)}</div>
  </details></>;
}
