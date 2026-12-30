import { z } from 'zod';
import {safePartialAssistant} from './iteration-review-reply-shape.js';

/** A progress signal is an observation, not a model verdict. Never accept arbitrary
 * process messages, tool arguments, stdout, source text or reasoning as telemetry. */
export const reviewMonitorKinds = ['accepted','checking','dispatched','client_started','client_activity','list','search','read','public_output','public_note','returned','validating','completed','failed','cancelled','interrupted'] as const;
export type MonitorKind = typeof reviewMonitorKinds[number];
export type ReviewObservation = {kind:Exclude<MonitorKind,'public_note'>; chars?:number} | {kind:'public_note'; note:string};
export type ObserveReview = (signal:ReviewObservation)=>void;
const sensitive = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|(?:[a-z]:[\\/]|https?:\/\/|(?:^|\s)\/(?:home|users|root)\/|-----BEGIN|<\/?(?:think|analysis|reasoning)\b|[a-z0-9_-]{24,}|(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|Bearer\s)|\b(?:secret|password|token|api.?key|credential)\s*[:=]|[\w.%+-]+@[\w.-]+\.[a-z]{2,})/i;
function safeNote(text:string){return text.length>=2&&text.length<=400&&safePartialAssistant.safeParse(text).success&&!sensitive.test(text)&&!/[{}`]/.test(text)}
// Only root fields from the review schema may precede the complete public
// assistantMessage. Track quoted/nested values; never scrape a nested quote.
export function publicReviewNote(raw:string):string|undefined{
 const input=raw.slice(0,12000).trimStart().replace(/^```(?:json)?\s*/i,'');
 if(input[0]!=='{'||!input.includes('"assistantMessage"'))return;
 let i=1;
 const space=()=>{while(i<input.length&&/\s/.test(input[i]!))i++};
 const str=()=>{space();if(input[i]!=='"')return;const start=i++;
   for(;i<input.length;i++){if(input[i]==='\\'){i++;continue}if(input[i]==='"'){i++;try{return JSON.parse(input.slice(start,i)) as string}catch{return}}}
 };
 const seen=new Set<string>();
 while(i<input.length&&seen.size<3){
   const key=str();if(!key||!['assistantMessage','suggestions','plan'].includes(key)||seen.has(key))return;seen.add(key);
   space();if(input[i++]!==':')return;space();
   if(key==='assistantMessage'){
     const t=str();space();
     if(typeof t!=='string'||(input[i]!==','&&input[i]!=='}')||!safeNote(t))return;
     return t.replace(/\s+/g,' ').trim().slice(0,220)||undefined;
   }
   const start=i,stack:string[]=[];if(input[i]!== (key==='plan'?'{':'['))return;
   for(;i<input.length;i++){
     const c=input[i];
     if(c==='"'){if(str()===undefined)return;i--;continue;}
     if(c==='['||c==='{')stack.push(c==='['?']':'}');
     else if(c===']'||c==='}'){if(stack.pop()!==c)return;if(!stack.length){i++;break;}}
   }
   if(stack.length)return;
   try{JSON.parse(input.slice(start,i))}catch{return}
   space();if(input[i++]!==',')return;
 }
}
const event=z.object({kind:z.enum(reviewMonitorKinds),at:z.string().datetime(),count:z.number().int().min(1).max(99999).optional(),chars:z.number().int().min(1).max(280000).optional(),note:z.string().max(220).refine(safeNote).optional()}).strict().refine(e=>e.note===undefined?e.kind!=='public_note':e.kind==='public_note');
export const reviewMonitorSchema=z.object({requestId:z.string().uuid(),events:z.array(event).min(1).max(reviewMonitorKinds.length)}).strict();
export type ReviewMonitor = z.infer<typeof reviewMonitorSchema>;
const signalKinds=new Set<string>(reviewMonitorKinds);
const repeated=new Set<MonitorKind>(['list','search','read','client_activity','public_output']);
// Fixed size: at most one row per semantic kind and one deferred write per
// interval. Repeated chunks aggregate; there is no periodic heartbeat.
export function openReviewMonitor(requestId:string,now:()=>string,changed:()=>void,interval=1500){
 const rows=new Map<MonitorKind,ReviewMonitor['events'][number]>();let timer:ReturnType<typeof setTimeout>|undefined,closed=false;
 function put(s:ReviewObservation,notify:boolean){
  if(closed||!signalKinds.has(s.kind)||(s.kind==='public_note'&&(typeof s.note!=='string'||s.note.length>220||!safeNote(s.note))))return;
  const previous=rows.get(s.kind);if(previous&&!repeated.has(s.kind))return;
  if(s.kind==='public_output'&&(s.chars===undefined||!Number.isSafeInteger(s.chars)||s.chars<1||s.chars>280000||s.chars<=(previous?.chars??0)))return;
  const entry={kind:s.kind,at:now(),...(repeated.has(s.kind)&&s.kind!=='public_output'?{count:Math.min(99999,(previous?.count??0)+1)}:{}),
    ...(s.kind==='public_output'?{chars:s.chars}:{}),...(s.kind==='public_note'?{note:s.note}:{})};
  rows.delete(s.kind);rows.set(s.kind,entry);
  if(notify&&!timer){timer=setTimeout(()=>{timer=undefined;if(!closed)changed()},interval);timer.unref?.();}
 }
 put({kind:'accepted'},false);
 return {observe:(s:ReviewObservation)=>put(s,true),snapshot:():ReviewMonitor=>({requestId,events:[...rows.values()].map(e=>({...e}))}),
  finish(kind:'completed'|'cancelled'|'interrupted'|'failed'){if(!closed)put({kind},false);closed=true;if(timer)clearTimeout(timer);timer=undefined;},get closed(){return closed;}};
}
export function withReviewMonitor(history:ReviewMonitor[]|undefined,record:ReviewMonitor):ReviewMonitor[]{
 return [...(history??[]).filter(entry=>entry.requestId!==record.requestId),record].slice(-17);
}
