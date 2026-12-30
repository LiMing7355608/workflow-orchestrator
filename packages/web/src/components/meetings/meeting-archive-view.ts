import type { MeetingArchiveView } from '../../../../core/src/meeting-archive';
import { getActor } from '../../lib/identity';
import { operation } from '../../lib/api';
import type { GalaxyArchive } from './MeetingGalaxy';

const required = ['plan','review','spec','handoff'] as const;

export function archiveComplete(view: MeetingArchiveView | null | undefined) {
  const pub=view?.publication;
  return Boolean(pub && typeof view?.directory==='string' && view.directory.trim() &&
    Number.isInteger(pub.revision) && Number.isInteger(pub.round) && /^[a-f0-9]{64}$/i.test(pub.reportSha256) &&
    typeof pub.publishedAt==='string' && pub.publishedAt.length>0 &&
    ((view.status==='conditional'&&pub.outcome==='conditional')||
     (['ready','protected'].includes(view.status)&&pub.outcome==='formal')) &&
    required.every(kind => view.files.filter(f=>f.kind===kind).length===1 && view.files.some(f=>f.kind===kind&&f.state==='saved')));
}

/** Read-only publication evidence, never inferred from report text or a meeting's completion. */
export function archivePresentation(view: MeetingArchiveView | null | undefined, loading: boolean, summary: boolean, hasReport: boolean, stale=false): Pick<GalaxyArchive,'state'|'animate'|'label'> {
  if(summary&&!stale)return {state:'archiving',animate:true,label:'正在汇总方案'};
  if(stale)return {state:'partial',animate:false,label:'保存状态待同步'};
  if(loading)return {state:'waiting',animate:false,label:'核验本地归档中'};
  if(archiveComplete(view)){
    if(view?.status==='ready')return {state:'archived',animate:false,label:'已保存本地'};
    if(view?.status==='conditional')return {state:'partial',animate:false,label:'有条件版已保存'};
    if(view?.status==='protected')return {state:'partial',animate:false,label:'正式旧版已保留'};
  }
  if(view?.status==='error'||view?.status==='ready'||view?.status==='conditional'||view?.status==='protected')return {state:'partial',animate:false,label:'本地归档不完整'};
  if(!view)return {state:hasReport?'partial':'waiting',animate:false,label:hasReport?'保存状态未核实':'等待归档'};
  return {state:hasReport?'partial':'waiting',animate:false,label:hasReport?'尚未发布本地':'等待归档'};
}

export function archiveFileLabel(view: MeetingArchiveView|null|undefined,kind:'plan'|'review',loading:boolean,stale:boolean) {
  if(stale)return '状态待同步';
  if(loading)return '核验中';
  const found=view?.files.find(f=>f.kind===kind);
  if(found?.state==='saved')return view?.status==='protected'?'上版已保存':'已保存本地';
  if(found?.state==='conflict')return '文件冲突';
  if(found?.state==='failed')return '保存失败';
  if(found?.state==='missing')return '文件未保存';
  return view?'尚未保存':'未核实保存';
}

export async function readMeetingArchive(id:string,signal:AbortSignal):Promise<MeetingArchiveView|null> {
  try {
    const response=await fetch('/api/meetings/'+encodeURIComponent(id)+'/archive',{
      headers:{Accept:'application/json','X-Actor':encodeURIComponent(getActor())},signal,cache:'no-store',
    });
    if(!response.ok)return null;
    const body=await response.json() as MeetingArchiveView;
    if(!body||!['pending','ready','conditional','protected','error'].includes(body.status)||!Array.isArray(body.files)||
      !body.files.every(f=>f&&required.includes(f.kind)&&typeof f.name==='string'&&['saved','missing','conflict','failed'].includes(f.state)))return null;
    return body;
  } catch {return null;}
}
export function openMeetingArchive(id:string,view:MeetingArchiveView) {
  const p=view.publication;
  if(!p||!archiveComplete(view))return Promise.reject(new Error('本地归档尚未核验完成。'));
  return operation<{ok:boolean}>('/api/meetings/'+encodeURIComponent(id)+'/archive/open-folder','POST',
    {reportSha256:p.reportSha256,revision:p.revision,round:p.round});
}
