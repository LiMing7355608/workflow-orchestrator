import { Archive, ChevronLeft, ChevronRight, Network } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ModelMark, ModelDisplay, ClientSource } from '../agents/ModelIdentity';
import { MeetingRoleMark, meetingRoleKind } from '../agents/MeetingRoleMark';
import { ReasoningBadge, ReasoningStrength } from '../agents/ReasoningBadge';
import { modelPresentation, modelConnection } from '../../lib/model-presentation';
import type { ReasoningReceipt } from '../../types/operations';
import type { MonitorState } from '../monitor/monitor-data';
import { MonitorStatus } from '../monitor/MonitorStatus';
import { leadJob, returnLabels, type RelayJob } from '../monitor/relay-model';
import { MeetingAgenda } from './MeetingAgenda';
import { buildGalaxyLayout, galaxyPath, galaxyPageSize, memberConnection, type GalaxyRect } from './meeting-galaxy-layout';
import './meeting-galaxy.css';

export interface GalaxyPerson {
  id:string; role:string; agentId?:string; client:string; model?:string;
  reasoning?:ReasoningReceipt; configuredReasoning?:string; state:MonitorState; label:string; open:()=>void;
}
export interface GalaxyArchive {
  state:'waiting'|'archiving'|'archived'|'partial'; animate:boolean; label?:string;
  content:ReactNode;
}
interface Props {
  members:GalaxyPerson[]; hub:GalaxyPerson; jobs:RelayJob[]; title:string; agenda:string; live:boolean;
  archive:GalaxyArchive; context?:ReactNode; picked?:string|null; speaker?:string|null; renderExtra?:(job:RelayJob)=>ReactNode;
}
const depthLabels:Record<string,string>={minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高',off:'关闭',none:'关闭',on:'开启'};
function Depth({person}: {person:GalaxyPerson}){
  return person.reasoning ? <ReasoningBadge value={person.reasoning}/> :
    <span className="reasoning-badge" data-depth-source={person.configuredReasoning?'configured':'unknown'}
      title={person.configuredReasoning?'已配置档位，尚未收到本次调用记录':'没有可验证的思考档位记录'}>
      <ReasoningStrength level={person.configuredReasoning}/><span>{person.configuredReasoning?'配置 '+(depthLabels[person.configuredReasoning]??person.configuredReasoning):'思考 未记录'}</span>
    </span>;
}
function position(r?:GalaxyRect){return r?{left:r.x,top:r.y,width:r.w}:undefined;}

export function MeetingGalaxy({members,hub,jobs,title,agenda,live,archive,context,picked,speaker,renderExtra}:Props){
  const root=useRef<HTMLDivElement>(null);
  const [manual,setManual]=useState<string|null>(null),[manualJob,setManualJob]=useState<string>();
  const intent=useRef<'browse'|'inspect'>('browse');
  const previous=useRef<string>();
  const pendingFocus=useRef<string>();
  const previousPicked=useRef<string|null|undefined>(picked);
  const previousSpeaker=useRef<string|null|undefined>(speaker);
  const byMember=useMemo(()=>{
    const map=new Map<string,RelayJob[]>();for(const j of jobs){const id=j.owner??hub.id;const group=map.get(id)??[];group.push(j);map.set(id,group);}return map;
  },[jobs,hub.id]);
  const ids=members.map(m=>m.id);
  const memberJobs=jobs.filter(j=>!!j.owner&&ids.includes(j.owner));
  const auto=leadJob(memberJobs,previous.current);
  const hostJob=jobs.find(j=>!j.owner&&j.state==='running');
  const autoJob=auto?.state==='running'?auto:hostJob??auto??leadJob(jobs);
  const autoId=autoJob?.owner??(autoJob?hub.id:members[0]?.id??hub.id);
  useLayoutEffect(()=>{previous.current=auto?.id;},[auto?.id]);
  useLayoutEffect(()=>{
    if(picked&&picked!==previousPicked.current){
      const job=jobs.find(j=>j.id===picked);if(job){intent.current='inspect';setManual(job.owner??hub.id);setManualJob(job.id);}
    }
    previousPicked.current=picked;
  },[picked,jobs,hub.id]);
  useLayoutEffect(()=>{
    if(!speaker&&previousSpeaker.current&&intent.current==='inspect'){setManual(null);setManualJob(undefined);}
    previousSpeaker.current=speaker;
  },[speaker]);
  const paused=manual!==null;
  const owner=manual&&(ids.includes(manual)||manual===hub.id)?manual:autoId;
  const index=ids.indexOf(owner);
  const page=Math.max(0,Math.floor(index/galaxyPageSize)),pages=Math.max(1,Math.ceil(members.length/galaxyPageSize));
  const visible=members.slice(page*galaxyPageSize,(page+1)*galaxyPageSize);
  const visibleKey=JSON.stringify(visible.map(m=>m.id));
  const [measure,setMeasure]=useState<{width:number;heights:Record<string,number>;hub:number;archive:number}>({width:0,heights:{},hub:0,archive:0});
  const layout=useMemo(()=>buildGalaxyLayout(measure.width,visible.map(m=>measure.heights[m.id]||106),measure.hub||undefined,measure.archive||150),
    [measure,visibleKey]);
  const orbit=layout.mode==='orbit';
  useLayoutEffect(()=>{
    const el=root.current;if(!el)return;
    const measureOnce=()=>{
      const width=el.clientWidth;
      const heights=Object.fromEntries([...el.querySelectorAll<HTMLElement>('.galaxy-member[data-member]')].map(n=>[n.dataset.member!,n.offsetHeight]));
      const hubH=el.querySelector<HTMLElement>('.galaxy-hub')?.offsetHeight??0;
      const archiveH=el.querySelector<HTMLElement>('.galaxy-archive')?.offsetHeight??0;
      setMeasure(old=>old.width===width&&old.hub===hubH&&old.archive===archiveH&&JSON.stringify(old.heights)===JSON.stringify(heights)?old:{width,heights,hub:hubH,archive:archiveH});
    };
    const ro=new ResizeObserver(measureOnce);ro.observe(el);
    for(const item of el.querySelectorAll('.galaxy-member,.galaxy-hub,.galaxy-archive'))ro.observe(item);
    measureOnce();return()=>ro.disconnect();
  },[visibleKey,orbit,layout.sideArchive,layout.cardWidth,layout.hubWidth]);
  useLayoutEffect(()=>{
    const target=pendingFocus.current;if(!target)return;
    const button=[...root.current?.querySelectorAll<HTMLButtonElement>('.galaxy-member-select')??[]].find(b=>b.dataset.memberSelect===target);
    if(button){pendingFocus.current=undefined;button.focus({preventScroll:true});if(!orbit)button.scrollIntoView({block:'nearest'});}
  },[owner,visibleKey,orbit]);
  function browse(id:string){intent.current='browse';setManual(id===autoId?null:id);setManualJob(undefined);}
  function inspect(person:GalaxyPerson,job?:RelayJob){intent.current='inspect';setManual(person.id);setManualJob(job?.id);if(job)job.onOpen();else person.open();}
  function movePage(next:number){const m=members[next*galaxyPageSize];if(m)browse(m.id);}
  function keys(e:KeyboardEvent<HTMLDivElement>){
    if(!members.length||!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End','PageDown','PageUp'].includes(e.key))return;
    const target=e.target as HTMLElement;if(target!==e.currentTarget&&!target.closest('.galaxy-member-select'))return;
    e.preventDefault();const delta=({ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1,PageDown:galaxyPageSize,PageUp:-galaxyPageSize} as Record<string,number>)[e.key]??0;
    const next=e.key==='Home'?0:e.key==='End'?members.length-1:Math.max(0,Math.min(members.length-1,Math.max(0,index)+delta));
    pendingFocus.current=members[next]!.id;browse(members[next]!.id);
    if(next===index){pendingFocus.current=undefined;root.current?.querySelector<HTMLButtonElement>('.galaxy-member[data-selected=true] .galaxy-member-select')?.focus({preventScroll:true});}
  }
  function currentJob(id:string) {
    const group=byMember.get(id)??[];
    return (owner===id?group.find(j=>j.id===manualJob):undefined)??leadJob(group);
  }
  function receiptActions(id:string){
    const extras=(byMember.get(id)??[]).flatMap(j=>{const content=renderExtra?.(j);return content?[{j,content}]:[];});
    return extras.length>0?<details className="galaxy-retry-disclosure"><summary>{extras.length} 项待处理回执</summary>
      <div>{extras.map(({j,content})=><div key={j.id}><button type="button" className="galaxy-retry-record" onClick={()=>j.onOpen()}>{j.title}</button>{content}</div>)}</div>
    </details>:null;
  }
  const done=jobs.filter(j=>j.state==='completed').length;
  const running=jobs.filter(j=>j.state==='running'&&j.evidence.sent).length;
  const archiveColor=archive.state==='archived'?'result':archive.state==='archiving'?'dispatch':archive.state==='partial'?'partial':'idle';
  const archiveNode=<section className="galaxy-archive" aria-label="归档" data-archive-state={archive.state} style={orbit&&layout.sideArchive?position(layout.archive):undefined}>
    <div className="galaxy-archive-title"><span className="galaxy-archive-orb"><Archive aria-hidden="true"/></span><span><strong>归档</strong><small>{archive.label??(archive.state==='archived'?'归档记录已核实':archive.state==='archiving'?'正在汇总':archive.state==='partial'?'归档待核实':'等待归档')}</small></span></div>
    <div className="galaxy-archive-content">{archive.content}</div>
  </section>;
  return <div className="meeting-galaxy" data-follow={!paused} data-active-member={owner} data-page={page+1}>
    <header className="galaxy-header"><div className="galaxy-title"><Network aria-hidden="true"/><h3>{title}</h3><span>{members.length+1} 位成员</span></div>
      <div className="galaxy-agenda"><MeetingAgenda agenda={agenda} showPreview={false}/></div><div className="galaxy-controls"><span className="galaxy-context">{context}</span></div></header>
    <div ref={root} className="galaxy-stage" data-mode={layout.mode} data-archive-position={orbit&&layout.sideArchive?'side':'below'} role="region"
      tabIndex={0} aria-label="会议圆桌成员，使用方向键选择，Home和End切换首末成员" onKeyDown={keys}>
      <div className="galaxy-map" style={orbit?{height:layout.height}:undefined}>
        {orbit&&<svg className="galaxy-orbits" width="100%" height="100%" viewBox={'0 0 '+layout.width+' '+layout.height} aria-hidden="true">
          {visible.map((m,i)=>{
            const seat=layout.seats[i];if(!seat)return null;
            const connection=memberConnection(byMember.get(m.id)??[],currentJob(m.id),live);
            const d=galaxyPath(layout.hub,seat,'dispatch');
            const activePath=connection.direction==='return'?galaxyPath(layout.hub,seat,'return'):d;
            return <g key={m.id} className="galaxy-wire" data-direction={connection.direction} data-job={connection.id} data-member={m.id}
              data-kind={connection.kind} data-live={connection.active||undefined}>
              <path d={d} className="galaxy-wire-path"/>
              {connection.active&&<path d={activePath} pathLength={100} className="galaxy-wire-pulse"/>}
            </g>;
          })}
          {layout.archive&&<g className="galaxy-archive-wire" data-archive-link={archive.state} data-kind={archiveColor} data-live={archive.animate||undefined}>
            <path className="galaxy-wire-path" d={galaxyPath(layout.hub,layout.archive,'dispatch')}/>
            {archive.animate&&<path className="galaxy-wire-pulse" pathLength={100} d={galaxyPath(layout.hub,layout.archive,'dispatch')}/>}
          </g>}
        </svg>}
        <article className="galaxy-hub" data-meeting-profession="host" data-family={modelPresentation(hub.model).family} data-selected={owner===hub.id} data-state={hub.state} style={orbit?{...position(layout.hub),minHeight:layout.hubWidth}:undefined}>
          <button type="button" className="galaxy-hub-select" onClick={()=>inspect(hub,currentJob(hub.id))} aria-pressed={owner===hub.id} aria-label="主持与调度详情" title="查看主持人与调度记录">
            <MeetingRoleMark role="host"/><span className="galaxy-hub-role">主持与调度</span>
            <span className="galaxy-hub-model-row">
              <strong><ModelDisplay raw={hub.model}/></strong>
              <ModelMark raw={hub.model} className="model-mark-watermark galaxy-brand-badge" variant="watermark"/>
            </span>
            <ClientSource className="galaxy-source" agentId={hub.agentId} label={modelConnection(hub.model,hub.client)}/>
            <Depth person={hub}/><MonitorStatus withIcon state={hub.state} label={hub.label}/>
            <span className="galaxy-hub-progress">{jobs.length?<>{done}/{jobs.length} 已返回 · {running} 进行中</>:'暂无调用记录'}</span>
          </button>{receiptActions(hub.id)}
        </article>
        {visible.map((m,i)=>{
          const group=byMember.get(m.id)??[],model=modelPresentation(m.model),seatJob=currentJob(m.id);
          const connection=memberConnection(group,seatJob,live);
          const activeCount=group.filter(j=>j.state==='running'&&j.evidence.sent).length;
          const profession=meetingRoleKind(m.role,false);
          const label=[m.role,model.name,modelConnection(m.model,m.client),m.label,connection.returned&&returnLabels[connection.returned]].filter(Boolean).join(' · ');
          return <article key={m.id} className="galaxy-member" data-member={m.id} data-meeting-profession={profession??'general'} data-selected={owner===m.id} data-family={model.family} data-state={m.state} data-active={connection.active||undefined} style={orbit?position(layout.seats[i]):undefined}>
            <button type="button" className="galaxy-member-select" data-member-select={m.id} aria-pressed={owner===m.id}
              aria-label={'查看 '+label+' 的记录'} title={label+' · '+model.title} onClick={()=>inspect(m,seatJob)}>
              <span className="galaxy-member-identity"><MeetingRoleMark role={profession}/><strong>{m.role}</strong></span>
              <span className="galaxy-member-model-row">
                <ModelDisplay raw={m.model} className="galaxy-model"/>
                <ModelMark raw={m.model} className="model-mark-watermark galaxy-brand-badge" variant="watermark"/>
              </span>
              <span className="galaxy-member-meta"><MonitorStatus state={m.state} withIcon label={m.label}/><Depth person={m}/>{activeCount>1&&<span className="galaxy-concurrent-fact">{activeCount} 项并行</span>}</span>
              <ClientSource className="galaxy-source" agentId={m.agentId} label={modelConnection(m.model,m.client)}/>
            </button>{receiptActions(m.id)}
          </article>;
        })}
        {orbit&&layout.sideArchive&&archiveNode}
      </div>
      {!(orbit&&layout.sideArchive)&&archiveNode}
    </div>
    {pages>1&&<div className="galaxy-pages" aria-label="成员分页"><button type="button" disabled={page===0} aria-label="上一组成员" onClick={()=>movePage(page-1)}><ChevronLeft/></button><span>{page*galaxyPageSize+1}–{Math.min(members.length,(page+1)*galaxyPageSize)} / {members.length}</span><button type="button" disabled={page>=pages-1} aria-label="下一组成员" onClick={()=>movePage(page+1)}><ChevronRight/></button></div>}
  </div>;
}
