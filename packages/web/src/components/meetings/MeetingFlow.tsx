import { BookOpenText, ChevronDown, ChevronRight, FileCheck2, FolderOpen, GanttChart, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { AgentProfile } from '../../types/agent';
import type { AgentInterval, MeetingTurnDecision, MeetingView } from '../../types/operations';
import { MeetingGalaxy, type GalaxyPerson, type GalaxyArchive } from './MeetingGalaxy';
import { intervalEvidence, type RelayJob } from '../monitor/relay-model';
import { MonitorTimeline } from '../monitor/MonitorTimeline';
import { brandOf, type MonitorAgent, type MonitorState } from '../monitor/monitor-data';
import { Button } from '../ui/Button';
import { phaseTitles } from './FocusedReviewPanel';
import type { MeetingArchiveView } from '../../../../core/src/meeting-archive';
import { archiveComplete, archiveFileLabel, archivePresentation, openMeetingArchive, readMeetingArchive } from './meeting-archive-view';
import '../monitor/monitor.css';

export type MeetingSpeaker = 'host' | `role:${string}`;
export const isMeetingHost = (turn: AgentInterval) => turn.speakerKind ? turn.speakerKind === 'host' : turn.lane === '主持人';

const stateLabels: Record<AgentInterval['status'], string> = {
  running: '进行中', completed: '已返回', interrupted: '已暂停', failed: '调用失败',
};
export const uncertainMeetingCall = (turn:AgentInterval|undefined,stale=false) =>
  Boolean(turn&&!turn.skipped&&turn.status==='running'&&(stale||turn.finishedAt));
export const meetingCallState = (turn?:AgentInterval,stale=false):MonitorState => turn?.skipped?'interrupted':
  uncertainMeetingCall(turn,stale)||turn?.status==='running'&&turn.queue?'waiting':turn?.status??'pending';
export const meetingCallLabel = (turn:AgentInterval,stale=false) => turn.skipped?'已跳过':
  uncertainMeetingCall(turn,stale)?'状态待同步':turn.status==='running'&&turn.queue?
    turn.queue.reason==='model'?'等待模型名额':'等待全局名额':stateLabels[turn.status];

// Call labels often repeat the whole role name already printed next to them.
export function callSubject(title: string, owner: string) {
  const suffix = ' · ' + owner;
  return title.endsWith(suffix) && title.length > suffix.length ? title.slice(0, -suffix.length) : title;
}

export function MeetingFlow({ room, catalogue, intervals, speaker, picked, onSpeaker, onTurn, onDecision, onDelivery, onReview, stale = false }: {
  room: MeetingView;
  catalogue: AgentProfile[];
  intervals: AgentInterval[];
  speaker: MeetingSpeaker | null;
  picked: string | null;
  onSpeaker: (voice: MeetingSpeaker) => void;
  onTurn: (id: string) => void;
  onDecision: (id: string, decision: MeetingTurnDecision) => Promise<void>;
  onDelivery: () => void;
  onReview: () => void;
  stale?: boolean;
}) {
  const [deciding, setDeciding] = useState<string>();
  const [error, setError] = useState('');
  const [historyOpen,setHistoryOpen] = useState(false);
  const [historyVisited,setHistoryVisited] = useState(false);
  const [archiveRead,setArchiveRead]=useState<{key:object;value:MeetingArchiveView|null}>();
  const [folderBusy,setFolderBusy]=useState(false),[folderError,setFolderError]=useState('');
  // Scope a receipt to the current visible publication; a previous room or
  // changed report can never flash a green saved badge while verification runs.
  const archiveKey=useMemo(()=>({id:room.id}),[room.id,room.revision,room.round,room.status,
    room.report,room.reportStale,room.reportOutcome,room.focused?.outcome,stale]);
  useEffect(()=>{
    if(stale)return;
    let disposed=false;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const controller=new AbortController();
    async function read(){
      const value=await readMeetingArchive(room.id,AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]));
      if(disposed)return;
      setArchiveRead({key:archiveKey,value});
      timer=setTimeout(read,archiveComplete(value)?15000:5000);
    }
    void read();
    return()=>{disposed=true;controller.abort();if(timer)clearTimeout(timer);};
  },[archiveKey,room.id,stale]);
  const archiveView=archiveRead?.key===archiveKey?archiveRead.value:undefined;
  const archiveLoading=!stale&&archiveRead?.key!==archiveKey;
  useEffect(()=>{setFolderError('');},[archiveKey]);
  async function showArchiveFolder(){
    if(stale||folderBusy||!archiveView||!archiveComplete(archiveView))return;
    setFolderBusy(true);setFolderError('');
    try{await openMeetingArchive(room.id,archiveView);}
    catch(err){setFolderError((err as Error).message||'无法打开归档目录。');}
    finally{setFolderBusy(false);}
  }
  // The monitor owns only this meeting's actual turn records.
  const ownIntervals = intervals.filter(turn=>turn.runId===room.id);
  const stateOf = (turn?:AgentInterval)=>meetingCallState(turn,stale);
  const labelOf = (turn:AgentInterval)=>meetingCallLabel(turn,stale);
  const uncertainCallIds=new Set(ownIntervals.filter(t=>uncertainMeetingCall(t,stale)).map(t=>t.id));
  const live = ownIntervals.filter(turn=>stateOf(turn)==='running');
  const inProgress = room.status === 'running' || room.status === 'organizing' || live.length > 0;
  const concurrentMembers=new Set(live.filter(t=>!isMeetingHost(t)&&t.runId===room.id).map(t=>t.lane??t.agentId));
  const waiting = ownIntervals.filter((turn) => turn.canRetry).length;
  const queued = ownIntervals.filter(turn=>Boolean(turn.queue)&&!uncertainCallIds.has(turn.id)&&stateOf(turn)==='waiting').length;
  const host = catalogue.find((agent) => agent.id === room.host.agentId);
  const hostLabel = host?.label ?? room.host.agentId;

  const hostCalls = ownIntervals.filter(isMeetingHost);
  const latestHost = hostCalls.find(turn=>stateOf(turn)==='running') ?? hostCalls[0];
  const hostModel = latestHost ? latestHost.model : room.host.model ?? host?.defaultModel;
  const round = room.reviewRounds?.at(-1);
  const review = room.focused;
  const currentRound = review?.number ?? round?.number;
  const roundTurns = (calls: AgentInterval[]) => {
    const latest = calls.filter((turn) => !currentRound || turn.round === currentRound).slice(0, 1);
    return calls.filter((turn) => turn.canRetry || turn.status === 'running' || latest.includes(turn)).reverse();
  };
  const roles = room.roles.map((role) => {
    const profile = catalogue.find((agent) => agent.id === role.agentId);
    const calls = ownIntervals.filter((turn) => !isMeetingHost(turn) && turn.lane === role.name);
    const current = roundTurns(calls);
    const latest = current.find(turn=>stateOf(turn)==='running') ?? current.at(-1);
    return { role, calls, current, latest, profile, brand: brandOf(role.agentId), model: latest ? latest.model : role.model ?? profile?.defaultModel };
  });
  const lanes: MonitorAgent[] = [
    ...roles.map(({ role, calls, latest, brand, model }) => ({
      id: 'role:' + role.name, label: role.name, brand, model, reasoning:latest?.reasoning, tasks: [], calls,
      state: stateOf(latest),
    })),
    { id: 'host', label: '主持人', brand: brandOf(room.host.agentId), model: hostModel, reasoning:latestHost?.reasoning,
      tasks: [], calls: hostCalls, state: stateOf(latestHost) },
  ];

  async function decide(turnId: string, decision: MeetingTurnDecision) {
    if (stale) return;
    setDeciding(turnId);
    setError('');
    try { await onDecision(turnId, decision); }
    catch (failure) { setError((failure as Error).message); }
    finally { setDeciding(undefined); }
  }

  function retryActions(turn: AgentInterval) {
    if (!turn.canRetry) return null;
    return <div className="space-y-1 px-3 pb-2">
      {turn.error && <p className="break-words text-[11px] text-muted">{turn.error}</p>}
      <div className="flex flex-wrap items-center gap-1">
        <Button size="sm" variant="secondary" disabled={stale || Boolean(deciding)} aria-label={'重试 ' + turn.title}
          onClick={() => void decide(turn.id, 'retry')}><RotateCcw className="size-3.5" />重试</Button>
        <Button size="sm" variant="ghost" disabled={stale || Boolean(deciding)} aria-label={'跳过 ' + turn.title}
          onClick={() => void decide(turn.id, 'skip')}>跳过</Button>
      </div>
    </div>;
  }

  const members: GalaxyPerson[]=roles.map(({role,latest,model})=>{
    const aid=latest?.agentId ?? role.agentId;
    const client=latest?.agentLabel ?? catalogue.find(x=>x.id===aid)?.label ?? aid;
    return {id:'role:'+role.name,role:role.name,client:client||'待分配客户端',agentId:aid,
      model,state:stateOf(latest),label:latest?labelOf(latest):'待命',
      reasoning:latest?.reasoning,configuredReasoning:latest?undefined:role.reasoning,
      open:()=>onSpeaker(`role:${role.name}`)};
  });
  const visibleTurns=[...roles.flatMap(r=>r.current),...roundTurns(hostCalls)];
  const byId=new Map(visibleTurns.map(t=>[t.id,t]));
  const jobs:RelayJob[]=visibleTurns.map(t=>({id:t.id,title:isMeetingHost(t)?t.title:callSubject(t.title,t.lane??''),
    owner:isMeetingHost(t)?undefined:'role:'+t.lane,state:stateOf(t),label:labelOf(t),
    evidence:intervalEvidence(t),onOpen:()=>onTurn(t.id)}));
  const realSummary=!stale&&room.status==='running'&&latestHost?.title==='汇总会议方案'&&stateOf(latestHost)==='running'&&intervalEvidence(latestHost).sent;
  const archiveFacts=archivePresentation(archiveView,archiveLoading,Boolean(realSummary),Boolean(room.report),stale);
  const archive:GalaxyArchive={...archiveFacts,content:<>
    <button type="button" className="galaxy-archive-entry" data-archive-entry="files" onClick={onDelivery}
      title="查看项目计划书">
      <BookOpenText className="galaxy-archive-entry-icon" aria-hidden="true"/>
      <span className="galaxy-archive-entry-info"><strong>项目计划书</strong>
        <small data-file-state={stale?'unknown':archiveView?.files.find(f=>f.kind==='plan')?.state??'unknown'}>{archiveFileLabel(archiveView,'plan',archiveLoading,stale)}</small></span>
      <ChevronRight className="galaxy-archive-chevron" aria-hidden="true"/>
    </button>
    <button type="button" className="galaxy-archive-entry" data-archive-entry="reports" onClick={onReview}
      title={review?phaseTitles[review.phase]:'查看复核报告'}>
      <FileCheck2 className="galaxy-archive-entry-icon" aria-hidden="true"/>
      <span className="galaxy-archive-entry-info"><strong>复核报告</strong>
        <small data-file-state={stale?'unknown':archiveView?.files.find(f=>f.kind==='review')?.state??'unknown'}>{archiveFileLabel(archiveView,'review',archiveLoading,stale)}</small></span>
      <ChevronRight className="galaxy-archive-chevron" aria-hidden="true"/>
    </button>
    {!stale&&!archiveLoading&&archiveComplete(archiveView)&&<button type="button" className="galaxy-archive-folder"
      disabled={folderBusy} title={archiveView?.directory} onClick={()=>void showArchiveFolder()}>
      <FolderOpen aria-hidden="true"/> <span>{folderBusy?'正在打开':'打开本地目录'}</span>
    </button>}
    {folderError&&<small className="galaxy-archive-error" role="alert">{folderError}</small>}
  </>};
  return <section className="run-monitor meeting-monitor" aria-label="会议编排">
    {error&&<p role="alert" className="px-3 pb-2 text-xs text-danger">{error}</p>}
    <MeetingGalaxy members={members} jobs={jobs} title={room.title} agenda={room.agenda} speaker={speaker} live={!stale&&inProgress} picked={picked} archive={archive}
      hub={{id:'host',role:'主持人',agentId:latestHost?.agentId??room.host.agentId,
        client:latestHost?.agentLabel??hostLabel,model:hostModel,state:stateOf(latestHost),label:latestHost?labelOf(latestHost):'待命',
        reasoning:latestHost?.reasoning,configuredReasoning:latestHost?undefined:room.host.reasoning,open:()=>onSpeaker('host')}}
      context={<span data-meeting-monitor-state={stale?'stale':'current'}>
        {stale?'上次记录 · 当前状态未确认':review?phaseTitles[review.phase]:room.round?'第 '+room.round+' 轮':'会议状态'}
        {!stale&&live.length>0?' · '+live.length+' 项调用进行中':''}{!stale&&concurrentMembers.size>1?' · '+concurrentMembers.size+' 位并行':''}{!stale&&queued?' · '+queued+' 项排队':''}
        {waiting?' · '+waiting+' 项待重试或跳过':''}{!inProgress&&room.report?' · 方案已生成':''}
      </span>}
      renderExtra={j=>byId.has(j.id)?retryActions(byId.get(j.id)!):null}/>
    <details className="galaxy-history monitor-history" aria-label="会议调用时间轴" onToggle={e=>{setHistoryOpen(e.currentTarget.open);if(e.currentTarget.open)setHistoryVisited(true);}}>
      <summary><GanttChart aria-hidden="true"/><span>调用时间轴</span><small>{ownIntervals.filter(t=>!t.skipped&&!t.queue).length} 次调用</small><ChevronDown className="galaxy-history-chevron" aria-hidden="true"/></summary>
      {historyVisited&&<MonitorTimeline agents={lanes} live={inProgress&&!stale} clockRunning={historyOpen&&inProgress&&!stale} uncertainCallIds={uncertainCallIds} picked={picked??undefined} onCall={turn=>onTurn(turn.id)}/>}
    </details>
  </section>;
}
