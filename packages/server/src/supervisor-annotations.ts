import {createHash} from 'node:crypto';
import type {OrchestratorEvent} from '@orchestrator/core';
type Message=Extract<OrchestratorEvent,{type:'orchestrator.message'}>;
type Annotation=NonNullable<Message['receiptAnnotation']>;
const digest=(values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
export function correctableReceipts(runId:string, events:readonly OrchestratorEvent[]) {
  const seen=new Set<string>(),out:{id:string;type:Annotation['targetType'];at:string;nodeId?:string}[]=[];
  for(let i=events.length-1;i>=0 && out.length<12;i--){
    const e=events[i]!;
    if(e.runId!==runId || !(e.type==='node.failed'||e.type==='node.interrupted'||e.type==='review.verdict'||e.type==='supervisor.command'))continue;
    const nodeId='nodeId' in e?e.nodeId:e.receipt.nodeIds.length===1?e.receipt.nodeIds[0]:undefined;
    const id=digest([runId,e.type,e.at,nodeId??null,e.type==='supervisor.command'?e.receipt.requestId:e.type==='review.verdict'?e.callId:null]);
    if(!seen.has(id)){seen.add(id);out.push({id,type:e.type,at:e.at,...(nodeId&&{nodeId})});}
  }
  return out;
}
export async function appendReceiptAnnotation(opts:{
  runId:string;requestId:string;targetId:string;note:string;events:readonly OrchestratorEvent[];
  active:()=>boolean;now:()=>string;emit:(event:Message)=>Promise<void>;
}):Promise<boolean>{
  const {runId,requestId,targetId,note,events}=opts;
  if(!opts.active() || !note.trim() || note.length>400 || !/^[a-f0-9]{64}$/.test(targetId))return false;
  const target=correctableReceipts(runId,events).find(e=>e.id===targetId);
  if(!target)return false;
  const id=digest(['receipt-annotation:v1',runId,requestId,targetId,note]);
  if(events.some(e=>e.type==='orchestrator.message'&& e.runId===runId && e.receiptAnnotation?.id===id))return true;
  const event:Message={type:'orchestrator.message',role:'orchestrator',at:opts.now(),runId,
    text:'回执补充 · '+(target.nodeId??'调度')+'（不改变原记录或运行状态）\n'+note,
    receiptAnnotation:{id,requestId,targetId,targetType:target.type,targetAt:target.at,...(target.nodeId&&{nodeId:target.nodeId})}};
  if(!opts.active())return false;
  await opts.emit(event);return true;
}
