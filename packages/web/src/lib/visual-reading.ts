import type { ChairReceiptNote, MeetingReadingVisual } from '../../../core/src/meeting-reading-visual';

const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const line=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=1200&&!/[\r\n]/u.test(v);
const optionalLine=(v:unknown)=>v===undefined||line(v);
const rows=(v:unknown,p:(x:Record<string,unknown>)=>boolean)=>Array.isArray(v)&&v.length<=30&&v.every(x=>record(x)&&p(x));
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
