import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ClipboardCheck, Hand, MessagesSquare } from 'lucide-react';
import { fetchMeetings, fetchRunDetail } from '../../lib/api';
import { artifactEvidenceState } from '../run/NodeArtifactEvidence';
import type { MeetingSummary } from '../../types/operations';
import type { WorkflowRunDetail,WorkflowRunSummary } from '../../types/workflow';

export type InboxEntry={id:string;kind:'approval'|'meeting'|'acceptance';title:string;evidence:string;href:string;at:string};
export const inboxCandidate=(r:WorkflowRunSummary)=>r.status!=='completed'&&(r.status==='waiting_for_boss'||!!r.artifactGate);
export function inboxEntries(runs:WorkflowRunSummary[],details:Record<string,WorkflowRunDetail>,meetings:MeetingSummary[]):InboxEntry[]{
 const entries:InboxEntry[]=[];
 for(const m of meetings)if(m.needsAdjudication===true)entries.push({id:'meeting:'+m.id,kind:'meeting',title:m.title,evidence:'第 '+m.round+' 轮正在等待人工裁决。',href:'/meetings/'+encodeURIComponent(m.id)+'?tab=adjudication',at:m.updatedAt});
 for(const r of runs.filter(inboxCandidate)){
  const d=details[r.id],base='/runs/'+encodeURIComponent(r.id)+'?view=graph';
  if(!d&&r.status==='waiting_for_boss')entries.push({id:'approval:'+r.id,kind:'approval',title:r.title,evidence:'运行状态为等待人工决定；节点详情尚未读取。',href:base,at:r.updatedAt});
  for(const n of d?.nodes??[]){
   const link=base+'&node='+encodeURIComponent(n.id);
   if(n.type==='approval'&&n.status==='waiting_approval')entries.push({id:'approval:'+r.id+':'+n.id,kind:'approval',title:n.title,evidence:r.title+' · 需要人工批准或退回。',href:link,at:r.updatedAt});
   if(n.status!=='failed'||!n.verification)continue;
   const state=artifactEvidenceState(n,r.artifactGate,r.artifactExpectation);
   if(state!=='failed'&&state!=='unavailable')continue;
   const check=n.verification.checks.find(item=>item.status!=='passed'&&item.blocking!==false);
   entries.push({id:'acceptance:'+r.id+':'+n.id,kind:'acceptance',title:n.title,evidence:r.title+' · '+(check?(check.path+'：'+check.reason):state==='failed'?'已配置的检查未通过。':'未取得足够证据。'),href:link,at:n.verification.at});
  }
 }
 return entries.sort((a,b)=>b.at.localeCompare(a.at)||a.id.localeCompare(b.id));
}
const labels={approval:'人工审批',meeting:'会议裁决',acceptance:'验收受阻'};
const icons={approval:Hand,meeting:MessagesSquare,acceptance:ClipboardCheck};
export function WorkbenchInbox({runs,live}:{runs:WorkflowRunSummary[];live:boolean}){
 const [meetings,setMeetings]=useState<MeetingSummary[]|null>(null);
 const [records,setRecords]=useState<Record<string,{at:string;detail:WorkflowRunDetail}>>({});
 const [miss,setMiss]=useState(false),[loading,setLoading]=useState(false),[more,setMore]=useState(false);
 const [refresh,setRefresh]=useState(0);
 useEffect(()=>{if(!live)return;const timer=window.setInterval(()=>{if(!document.hidden)setRefresh(x=>x+1)},30000);return()=>clearInterval(timer)},[live]);
 useEffect(()=>{if(!live)return;const controller=new AbortController();void fetchMeetings(controller.signal).then(ms=>{if(!controller.signal.aborted)setMeetings(ms)});return()=>controller.abort()},[live,refresh]);
 const key=JSON.stringify((live?runs:[]).filter(inboxCandidate).map(r=>[r.id,r.updatedAt]).sort());
 useEffect(()=>{let cancelled=false;const pairs=JSON.parse(key) as [string,string][];if(!live)return;
  const todo=pairs.filter(([id,at])=>records[id]?.at!==at);setLoading(todo.length>0);setMiss(false);
  async function check(){const result:typeof records={};let unavailable=false;for(let i=0;i<todo.length&&!cancelled;i+=3){
    await Promise.all(todo.slice(i,i+3).map(async([id,at])=>{const detail=await fetchRunDetail(id);if(detail)result[id]={at,detail};else unavailable=true}));
   }if(!cancelled){setRecords(old=>Object.fromEntries(pairs.flatMap(([id,at])=>result[id]?[[id,result[id]]]:old[id]?.at===at?[[id,old[id]]]:[])));setMiss(unavailable);setLoading(false)}
  }void check();return()=>{cancelled=true};
 // Cache only identical run revisions; this effect deliberately reacts to the server's id/time snapshot.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[key,live,refresh]);
 const details=Object.fromEntries(runs.flatMap(r=>{const cached=records[r.id];return cached&&cached.at===r.updatedAt?[[r.id,cached.detail]]:[]}));
 const entries=live?inboxEntries(runs,details,meetings??[]):[];
 return <section data-workbench-inbox="" aria-label="需要确认" className="studio-card rounded-studio border border-line bg-surface p-4">
 <header className="flex items-baseline justify-between gap-2"><h2 className="font-semibold">需要确认</h2><span className="text-xs text-muted">{entries.length} 项已确认</span></header>
 {!live?<p role="status" className="mt-2 text-sm text-muted">未连接实时工作区，不显示示例待办。</p>:<>
 {entries.length>0&&<ul className="mt-2 divide-y divide-line">{(more?entries:entries.slice(0,5)).map(item=>{const Icon=icons[item.kind];return <li key={item.id}><Link data-inbox-kind={item.kind} to={item.href} className="flex min-w-0 items-center gap-3 rounded-lg py-2.5 hover:bg-subtle focus-visible:outline-accent"><Icon className="size-4 shrink-0 text-accent"/><span className="min-w-0 flex-1"><small className="text-muted">{labels[item.kind]}</small><strong className="block truncate text-sm">{item.title}</strong><span className="block break-words text-xs text-muted">{item.evidence}</span></span><ArrowRight className="size-4 shrink-0 text-muted"/></Link></li>})}</ul>}
 {entries.length>5&&<button className="mt-2 text-xs text-accent" onClick={()=>setMore(!more)}>{more?'收起':'查看全部 '+entries.length+' 项'}</button>}
 <p role="status" className="mt-2 text-xs text-muted">{loading?'正在核对节点凭证。':miss||meetings===null?'部分来源尚未读取，未把它们算作无待办。':entries.length?'处理后，条目随工作区状态更新。':'目前没有待审批、待裁决或被验收拦住的节点。'}</p>
 </>}</section>;
}