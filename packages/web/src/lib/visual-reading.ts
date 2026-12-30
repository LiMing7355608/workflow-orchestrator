import type { ChairReceiptNote, MeetingReadingVisual } from '../../../core/src/meeting-reading-visual';

const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const line=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=1200&&!/[\r\n]/u.test(v);
const optionalLine=(v:unknown)=>v===undefined||line(v);
const rows=(v:unknown,p:(x:Record<string,unknown>)=>boolean)=>Array.isArray(v)&&v.length<=30&&v.every(x=>record(x)&&p(x));
import type { EnterpriseReading } from '../../../core/src/enterprise-reading';
import { dependencyOrder, type PlanWorkMap } from '../../../core/src/plan-work-map';
const strings=(x:unknown,max:number):x is string[]=>Array.isArray(x)&&x.length<=max&&x.every(line);
export function validWorkMap(v:unknown):v is PlanWorkMap {
  if(!record(v)||!strings(v.approach,3)||!strings(v.rollout,3)||!Array.isArray(v.tasks)||!v.tasks.length||v.tasks.length>36)return false;
  if(!v.tasks.every(t=>record(t)&&line(t.id)&&line(t.title)&&line(t.stage)&&line(t.owner)&&strings(t.dependsOn,36)&&
    strings(t.outputs,10)&&['none','direct','upstream'].includes(String(t.gate))&& typeof t.checks==='number'&&Number.isInteger(t.checks)&&t.checks>=0&&t.checks<=8&&
    (t.acceptance===undefined||(t.checks>0&&record(t.acceptance)&&line(t.acceptance.action)&&line(t.acceptance.expected)))))return false;
  const tasks=(v as unknown as PlanWorkMap).tasks, topo=dependencyOrder(tasks);if(!topo)return false;
  const byId=new Map(tasks.map(t=>[t.id,t]));return tasks.every(t=>t.gate==='direct'||((t.gate==='upstream')===t.dependsOn.some(id=>byId.get(id)!.gate!=='none')));
}
const nonnegative=(v:unknown,max=2000):v is number =>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=max;
function validEnterprise(v:unknown,work:unknown):v is EnterpriseReading {
  if(!validWorkMap(work)||!record(v)||typeof v.context!=='string'||!v.context.trim()||v.context.length>3000||
      !strings(v.scope,20)||!strings(v.excluded,15)||!strings(v.scenarios,20)||!strings(v.experience,3)||!strings(v.architecture,20)||!strings(v.rollout,15)||
      !nonnegative(v.omitted)||!Array.isArray(v.taskDetails)||v.taskDetails.length!==work.tasks.length||!Array.isArray(v.issues)||v.issues.length>48)return false;
  const ids=new Set(work.tasks.map(t=>t.id)),seen=new Set();
  return v.taskDetails.every(t=>record(t)&&typeof t.id==='string'&&ids.has(t.id)&&!seen.has(t.id)&&!!seen.add(t.id)&&line(t.objective)&&strings(t.activities,12)&&
    nonnegative(t.omittedActivities,12)&&nonnegative(t.omittedChecks,8)&&Array.isArray(t.acceptance)&&t.acceptance.length<=8&&t.acceptance.every(a=>record(a)&&line(a.action)&&line(a.expected)))&&
    v.issues.every(i=>record(i)&&line(i.id)&&line(i.title)&&line(i.question)&&['pending','verify','confirmed','planned'].includes(String(i.status))&&
      ['blocking','material','minor'].includes(String(i.consequence))&&optionalLine(i.response)&&strings(i.taskIds,36)&&i.taskIds.every(id=>ids.has(id)));
}
const statuses=new Set(['planned','excluded','confirmed','pending','verify']);

/** A malformed or newer format must fall back to the sealed reading copy, not partially drawn promises. */
export function checkedReadingVisual(v:unknown):MeetingReadingVisual|undefined {
  if(!record(v)||v.version!==1||(v.origin!=='chair'&&v.origin!=='spec')||!line(v.overview)||
    !rows(v.decisions,x=>line(x.topic)&&line(x.detail)&&typeof x.status==='string'&&statuses.has(x.status))||
    (v.moreDecisions!==undefined&&(!Number.isSafeInteger(v.moreDecisions)||Number(v.moreDecisions)<0))||
    !record(v.flow)||(v.flow.kind!=='sequence'&&v.flow.kind!=='scenarios')||
    !rows(v.flow.items,x=>line(x.title)&&optionalLine(x.detail))||
    (v.flow.kind==='sequence'&&(!Array.isArray(v.flow.items)||v.flow.items.length<2||v.flow.items.length>5))||
    (v.terms!==undefined&&(!Array.isArray(v.terms)||v.terms.length>6||!rows(v.terms,x=>line(x.abbr)&&line(x.meaning))))||
    (v.deliverables!==undefined&&(!Array.isArray(v.deliverables)||v.deliverables.length>30||!v.deliverables.every(line)))||
    (v.work!==undefined&&!validWorkMap(v.work))||
    (v.enterprise!==undefined&&!validEnterprise(v.enterprise,v.work))||
    !rows(v.milestones,x=>line(x.label)&&line(x.outcome)&&typeof x.conditional==='boolean')||
    !rows(v.examples,x=>line(x.title)&&line(x.action)&&line(x.result)&&(x.conditional===undefined||typeof x.conditional==='boolean')))return;
  return v as unknown as MeetingReadingVisual;
}
export function checkedReceiptNote(note:unknown):ChairReceiptNote|undefined {
  if(record(note)&&line(note.suggestion)&&optionalLine(note.reason)&&optionalLine(note.question))return note as unknown as ChairReceiptNote;
}
// The original reader copy is immutable. Carry every leading notice forward, including
// replay, unknown provenance and unresolved conditions. Never pass meeting messages into exports.
export function readingNotices(markdown:string):string[] {
  const notes:string[]=[];
  for(const line of markdown.split(/\r?\n/)){
    const s=line.trim();if(!s||/^#\s/.test(s))continue;
    const m=/^>\s?(.*)$/.exec(s);if(!m)break;if(m[1]?.trim())notes.push(m[1].trim());
  }
  return notes;
}

// Limitations are not background detail: show the canonical "交付限制" section on the cover.
export function readingLimits(markdown:string):string[] {
  const limits:string[]=[];let inSection=false;
  for(const s of markdown.split(/\r?\n/)){
    const heading=/^#{1,6}\s+(.+?)\s*$/.exec(s);
    if(heading){inSection=heading[1]==='交付限制';continue;}
    if(inSection&&s.trim())limits.push(s.trim().replace(/^[-*]\s+/u,'').replace(/\\([\\`*_\[\]<>])/gu,'$1'));
  }
  return limits;
}
