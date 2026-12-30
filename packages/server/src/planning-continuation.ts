import type {AgentProfile,OrchestratorEvent,RunFacts} from '@orchestrator/core';
import {safeParseDag,validateDag} from '@orchestrator/planner';

type Lane='generate'|'amend'|'check';
const usageRole=(v:object)=>'activityRole' in v?v.activityRole:undefined;
/** Only host-authored session bindings for this exact run, lane, adapter and provider/model. */
export function nativePlannerLane(events:readonly OrchestratorEvent[], runId:string, lane:Lane, agentId:string, model?:string) {
  const ids=new Set<string>();
  let previous=false;
  let mismatch=false;
  for (const e of events) {
    if(e.runId!==runId) continue;
    if(e.type==='agent.session' && !e.nodeId && e.plannerLane===lane){
      // An explicitly chosen different review grant is a separate reviewer, not a replacement for this one.
      if(lane==='check' && (e.agentId!==agentId || e.sessionModel!==model))continue;
      previous=true;
      if(e.agentId!==agentId || e.sessionModel!==model) mismatch=true;
      else ids.add(e.sessionId);
    }
    if(e.type==='agent.usage' && !e.record.nodeId && usageRole(e.record)===(lane==='generate'?'plan':lane) && (lane!=='check'||(e.record.agentId===agentId&&e.record.requestedModel===model))) previous=true;
  }
  return {id:!mismatch&&ids.size===1?[...ids][0]:undefined,required:previous};
}

/** Pre-fix PM adapters archived their conversations. A crash between receiving a COMPLETE graph and
 * freezing it should not force even a single new model call. Only recover an unambiguously bound
 * public answer to the initial, unchanged goal. Never infer from free text, partial/failed turns,
 * older replans or different role/model; revalidate the full unmodified graph and let review run. */
export function recoverPublicPlan(run:RunFacts,goal:string,agentId:string,model:string|undefined,
    events:readonly OrchestratorEvent[],catalog:AgentProfile[]) {
  if(!model || goal!==run.goal || !run.supervisor) return;
  const own=events.filter(e=>e.runId===run.id);
  const starts=own.filter(e=>e.type==='plan.started');
  if(starts.length!==1 || starts[0]?.agentId!==agentId || own.some(e=>['run.frozen','plan.drafted','plan.checking'].includes(e.type)))return;
  const from=own.indexOf(starts[0]);
  const calls=new Map<string,'pending'|'completed'|'failed'|'interrupted'|string>();
  let latest:string|undefined;
  for(const e of own.slice(from+1)){
    if(e.type!=='agent.usage')continue;
    const r=e.record;
    if(r.nodeId||r.agentId!==agentId||usageRole(r)!=='plan'||r.outputBinding!=='admission-v1'||r.requestedModel!==model)continue;
    if(r.status==='pending' && !calls.has(r.id))calls.set(r.id,'pending');
    else if(calls.get(r.id)==='pending'){calls.set(r.id,r.status);if(r.status==='completed')latest=r.id;}
  }
  if(!latest||calls.get(latest)!=='completed')return;
  let answer='',size=0;
  for(const e of own.slice(from+1)){
    if(e.type!=='agent.output'||e.callId!==latest||e.nodeId||e.agentId!==agentId||e.kind!=='text')continue;
    size+=Buffer.byteLength(e.chunk);if(size>512_000)return;
    answer+=e.chunk;
  }
  const body=answer.trim().replace(/^PLANNER_OUTPUT_JSON\s*/,'');
  try{
    const parsed=safeParseDag(JSON.parse(body));
    if(!parsed.success||!validateDag(parsed.data,catalog,{modelGrants:run.modelGrants,meetingTeam:run.meetingTeam,requireDeliverables:run.requireDeliverables,requireInstalled:true}).ok)return;
    return {dag:parsed.data,attempts:[...calls.keys()].indexOf(latest)+1,agentId};
  }catch{return;}
}
