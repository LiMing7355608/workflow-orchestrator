import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CircleCheck, ClipboardCheck, FileCheck2, Hand, MessagesSquare } from 'lucide-react';
import { createSnapshotReader } from '../../lib/use-live-snapshot';
import { useLiveRefresh } from '../../lib/use-api';
import { fetchMeetings, fetchRunDetail } from '../../lib/api';
import { artifactEvidenceState, readableReceipt } from '../run/NodeArtifactEvidence';
import { Button } from '../ui/Button';
import type { MeetingSummary } from '../../types/operations';
import type { WorkflowRunDetail,WorkflowRunSummary } from '../../types/workflow';

export type InboxEntry={id:string;kind:'draft'|'approval'|'meeting'|'acceptance';title:string;evidence:string;href:string;at:string;exact?:false};
const parallelApproval = (r: WorkflowRunSummary) => r.status === 'running' && Boolean(r.pendingApprovalNodeIds?.length);
export const inboxCandidate = (r: WorkflowRunSummary) =>
  r.status !== 'completed' && (r.status === 'waiting_for_boss' || parallelApproval(r) || !!r.artifactGate);
// A branch can change at the same timestamp as another branch's approval.
const revision = (r: WorkflowRunSummary) => JSON.stringify([r.updatedAt, r.status, r.pendingApprovalNodeIds]);
export function inboxEntries(runs:WorkflowRunSummary[],details:Record<string,WorkflowRunDetail>,meetings:MeetingSummary[]):InboxEntry[]{
 const entries:InboxEntry[]=[];
 for(const m of meetings)if(m.needsAdjudication===true)entries.push({id:'meeting:'+m.id,kind:'meeting',title:m.title,evidence:'第 '+m.round+' 轮正在等待人工裁决。',href:'/meetings/'+encodeURIComponent(m.id)+'?tab=adjudication',at:m.updatedAt});
 for(const r of runs.filter(inboxCandidate)){
  const d=details[r.id],base='/runs/'+encodeURIComponent(r.id)+'?view=graph';
  if (r.status === 'waiting_for_boss' && d?.planDraft) {
    entries.push({
      id: 'draft:' + r.id, kind: 'draft', title: r.title,
      evidence: '核对任务与依赖后再派发。', href: '/runs/' + encodeURIComponent(r.id) + '?view=plan',
      at: d.planDraft.at,
    });
  }
  if(!d&&r.status==='waiting_for_boss')entries.push({id:'approval:'+r.id,kind:'approval',title:r.title,evidence:'运行状态为等待人工决定；节点详情尚未读取。',href:base,at:r.updatedAt,exact:false});
  for(const n of d?.nodes??[]){
   const link=base+'&node='+encodeURIComponent(n.id);
   if (n.status === 'waiting_approval' && (r.status === 'waiting_for_boss' ||
     (r.status === 'running' && r.pendingApprovalNodeIds?.includes(n.id)))) {
     const request=d?.pendingApprovals?.find(a=>a.nodeId===n.id&&a.reworkOnly),receipt=d?.reviewReceipts?.[n.id];
     const owner=d?.ownerReviewChoices?.[n.id];
     const count=receipt?.approvalId===request?.id&&receipt?new Set(receipt.issues.filter(i=>i.confirmedTarget).map(i=>i.nodeId)).size:0;
     entries.push({id:'approval:'+r.id+':'+n.id,kind:'approval',title:n.title,evidence:r.title+(owner?(owner.outcome==='waive'?' · 已跳过重跑，待条件验收':' · 编排器已回执，等待你决定是否重跑'):request?' · 查看返工回执'+(count?'（'+count+' 个建议节点）':''):' · 需要人工批准或退回。'),href:link,at:request?.requestedAt??r.updatedAt});
   }
   if(n.status!=='failed'||!n.verification)continue;
   const state=artifactEvidenceState(n,r.artifactGate,r.artifactExpectation);
   if(state!=='failed'&&state!=='unavailable')continue;
   const check=readableReceipt(n.verification) ? n.verification.checks.find(item=>item.status!=='passed'&&item.blocking!==false) : undefined;
   entries.push({id:'acceptance:'+r.id+':'+n.id,kind:'acceptance',title:n.title,evidence:r.title+' · '+(check?(check.path+'：'+check.reason):state==='failed'?'已配置的检查未通过。':'未取得足够证据。'),href:link+'&section=delivery',at:n.verification.at});
  }
 }
 return entries.sort((a,b)=>b.at.localeCompare(a.at)||a.id.localeCompare(b.id));
}
export const inboxLabels={draft:'草案确认',approval:'人工审批',meeting:'会议裁决',acceptance:'验收受阻'};
export const inboxIcons={draft:FileCheck2,approval:Hand,meeting:MessagesSquare,acceptance:ClipboardCheck};
export function useInboxData(runs: WorkflowRunSummary[], live: boolean, enabled = true) {
 const [meetings,setMeetings]=useState<MeetingSummary[]|null>();
 const [records,setRecords]=useState<Record<string,{at:string;detail:WorkflowRunDetail}>>({});
 const [miss,setMiss]=useState(false),[loading,setLoading]=useState(false);
 const [refresh,setRefresh]=useState(0);
 useEffect(()=>{if(!live||!enabled)return;const timer=window.setInterval(()=>{if(!document.hidden)setRefresh(x=>x+1)},30000);return()=>clearInterval(timer)},[live,enabled]);
 // A meeting can be decided without changing any run. Use the existing SSE connection,
 // not a second stream, and do not cancel a slow read for every incoming turn.
 const meetingReader = useRef<ReturnType<typeof createSnapshotReader<MeetingSummary[]>>>();
 useEffect(() => {
   if (!live || !enabled) { setMeetings(undefined); return; }
   const controller = new AbortController();
   const reader = createSnapshotReader(
     () => fetchMeetings(AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)])),
     rows => setMeetings(rows),
   );
   meetingReader.current = reader;
   void reader.start();
   return () => { reader.invalidate(); controller.abort(); meetingReader.current = undefined; };
 }, [live, enabled, refresh]);
 useLiveRefresh(live && enabled, () => { void meetingReader.current?.refresh(); }, {
   refreshIntervalMs: 500, accepts: ({ raw }) => raw?.type === 'meeting.updated',
 });
 const key=JSON.stringify((live&&enabled?runs:[]).filter(inboxCandidate).map(r=>[r.id,revision(r)]).sort());
 useEffect(()=>{const controller=new AbortController();const pairs=JSON.parse(key) as [string,string][];if(!live||!enabled)return;
  const todo=pairs.filter(([id,at])=>records[id]?.at!==at);setLoading(todo.length>0);setMiss(false);
  async function check(){const result:typeof records={};let unavailable=false;for(let i=0;i<todo.length&&!controller.signal.aborted;i+=3){
    await Promise.all(todo.slice(i,i+3).map(async([id,at])=>{const detail=await fetchRunDetail(id,AbortSignal.any([controller.signal,AbortSignal.timeout(8_000)]));if(detail)result[id]={at,detail};else unavailable=true}));
   }if(!controller.signal.aborted){setRecords(old=>Object.fromEntries(pairs.flatMap(([id,at])=>result[id]?[[id,result[id]]]:old[id]?.at===at?[[id,old[id]]]:[])));setMiss(unavailable);setLoading(false)}
  }void check();return()=>controller.abort();
 // Cache only identical run revisions; this effect deliberately reacts to the server's id/time snapshot.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[key,live,enabled,refresh]);
 const details=Object.fromEntries(runs.flatMap(r=>{const cached=records[r.id];return cached&&cached.at===revision(r)?[[r.id,cached.detail]]:[]}));
 const pendingRead = live && runs.some(r => inboxCandidate(r) && !details[r.id]) && !miss;
 const entries=live?inboxEntries(runs,details,meetings??[]):[];
 const unavailable = miss || meetings === null;
 const message = !live ? '工作区离线，恢复连接后查看待办。'
   : loading || pendingRead || meetings === undefined ? '正在更新待办…'
   : unavailable ? '部分待办暂时无法读取。'
   : entries.length ? null : '暂无待处理事项';
 const ready = live && !loading && !pendingRead && Array.isArray(meetings) && !unavailable;
 return { entries, ready, message, unavailable, loading, refresh: () => setRefresh(x => x + 1) };
}

export const InboxContext = createContext<{data: ReturnType<typeof useInboxData>; open: () => boolean} | null>(null);

export function WorkbenchInbox({runs,live}:{runs:WorkflowRunSummary[];live:boolean}){
 const shared=useContext(InboxContext);
 const fallback=useInboxData(runs,live,!shared);
 const { entries, ready, message, unavailable, loading, refresh } = shared?.data ?? fallback;
 const [more,setMore]=useState(false);
 return (
  <section data-workbench-inbox="" aria-label="全局待办" className="workbench-panel">
    <header className="studio-panel-heading">
      <h2>全局待办</h2>
      {shared && entries.length > 0 ? (
        <Button variant="secondary" size="sm" aria-haspopup="dialog"
          aria-label={ready ? '查看全部 ' + entries.length + ' 项待办' : '查看已读取的 ' + entries.length + ' 项待办'}
          onClick={shared.open}>
          {ready ? '查看全部 ' + entries.length + ' 项' : '已读取 ' + entries.length + ' 项'}
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </Button>
      ) : (
        <span className="workbench-count">
          {ready ? entries.length + ' 项待处理' : entries.length ? '已读取 ' + entries.length + ' 项' : '—'}
        </span>
      )}
    </header>
    {entries.length > 0 && <ul>
      {(more ? entries : entries.slice(0, 5)).map(item => {
        const Icon = inboxIcons[item.kind];
        return <li key={item.id}>
          <Link data-inbox-kind={item.kind} to={item.href}>
            <Icon className="size-4" aria-hidden="true" />
            <span className="min-w-0">
              <small>{inboxLabels[item.kind]}</small>
              <strong className="block truncate" title={item.title}>{item.title}</strong>
              <span className="block break-words">{item.evidence}</span>
            </span>
            <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </li>;
      })}
    </ul>}
    {!shared && entries.length > 5 && <button type="button" className="workbench-more" aria-expanded={more}
      onClick={() => setMore(!more)}>{more ? '收起' : '查看全部 ' + entries.length + ' 项'}</button>}
    {message && <div role="status" className="workbench-empty">
      {ready && <CircleCheck aria-hidden="true" />}
      <span>{message}</span>
      {live && unavailable && !loading && <button type="button" className="workbench-more"
        onClick={refresh}>重新读取</button>}
    </div>}
  </section>
 );
}
