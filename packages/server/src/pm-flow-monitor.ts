import { safeToolName, type ConversationEntry, type OrchestratorEvent, type RunFacts } from '@orchestrator/core';

type Level = 'neutral' | 'live' | 'good' | 'attention' | 'error';
export interface FlowEntry {
  id:string; journalOrder:number; at:string; type:OrchestratorEvent['type']; nodeId?:string;
  title?:string; actor?:string; label:string; detail?:string; level:Level; notice?:true;
}
type Legacy = {id:string; at:string; text:string; sources:string[]};
const prefix='流程监控 · ';
// Track only whitelisted labels on failed public tool events. Reverse insertion
// order matches the old formatter, including repeated-ID dedup and tied counts.
type FailedTools=Map<string,string>;
function warnings(tools:FailedTools|undefined){
  if(!tools?.size)return '';
  const counts=new Map<string,number>();
  for(const name of [...tools.values()].reverse())counts.set(name,(counts.get(name)??0)+1);
  const top=[...counts].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([name,n])=>name+' ×'+n);
  return ' · 期间有工具失败记录（'+top.join('、')+(counts.size>3?' 等':'')+'），详见事件流';
}
function project(run:RunFacts,event:OrchestratorEvent,index:number,failedTools:Map<string,FailedTools>,attempts:Map<string,Extract<OrchestratorEvent,{type:'node.started'}>['dispatch']>){
    const nodeId=event.type==='approval.requested'?event.record.nodeId:'nodeId' in event?event.nodeId:undefined;
    const node=nodeId?run.nodes[nodeId]:undefined;
    const status=event.type==='plan.started'?'正在拆解任务':
      event.type==='plan.checking'?'正在交叉核对方案':
      event.type==='plan.drafted'?'草案已生成，等待确认':
      event.type==='run.paused'?'运行已暂停':
      event.type==='run.resumed'?(event.externalOnly?'仅恢复外部终审接管；未派发模型':'运行已恢复'):
      event.type==='plan.failed'?'规划失败，等待调整':
      event.type==='run.frozen'?'任务图已确认':
      event.type==='node.started'?'开始执行':
      event.type==='node.published'?'已发布 '+event.commit.slice(0,8):
      event.type==='node.merged'?'已集成 '+event.merged.length+' 个节点'+(event.commit?' · '+event.commit.slice(0,8):''):
      event.type==='node.merge_conflict'?'集成冲突，未合并':
      event.type==='node.completed'?(node?.action==='merge' && event.delivery ?
        (event.delivery.archive ? '已保存成品和归档' : '已保存成品，未记录归档') : '已完成'):
      event.type==='node.failed'?'失败，已转入诊断':
      event.type==='node.interrupted'?'执行中断':
      event.type==='node.reset'?'已重置':
      event.type==='approval.requested'?'等待人工审批':
      event.type==='approval.decided'?(event.decision==='approve'?'审批通过':event.decision==='reject'?'审批驳回':'审批已转交'):
      event.type==='supervisor.command' && event.receipt.kind==='confirm' && run.completedAt?'已签收交付，本轮完成':
      event.type==='review.verdict'?(event.verdict==='approved'?'审查通过':event.minimalRework && run.reworkBoundaries?.some(r=>r.source==='review'&&r.id===(event.callId??event.nodeId)&&r.at===event.at&&event.minimalRework!.nodeIds.every(id=>r.nodeIds.includes(id)))
        ? '编排器已安排返工：'+event.minimalRework.nodeIds.map(id=>run.nodes[id]?.title??id).join('、')+'。修复后重新审查。'
        : '审查要求修改')+(event.issues?.length?'\n'+event.issues.map(i=>'· '+i.nodeId+' · '+i.reason.slice(0,110)).join('\n'):''):
      event.type==='review.escalated'?'审查尚未通过，可在节点中查看研判依据。':
      event.type==='supervisor.delivery.ready'?'交付就绪，等待确认':
      event.type==='run.completed'?'本轮已完成':undefined;
    if(!status)return;
    const dispatch=nodeId?attempts.get(nodeId):undefined;
    const actor=dispatch&&node&&dispatch.agentId!==node.agentId
      ? dispatch.agentLabel+' · '+dispatch.requestedModel+'（代跑 '+node.agentId+'）' : node?.agentId;
    const warning=event.type==='node.completed'||event.type==='node.failed' ? warnings(failedTools.get(event.nodeId)) : '';
    // Keep the historical formatter exact. The display text below never elevates
    // a generic failure into a claim that a diagnostic or a repair succeeded.
    const header=node ? node.title.slice(0,72)+(actor?' · '+actor:'')+' · ' : '';
    const legacyLine=header+status+warning;
    const error=event.type==='node.failed'||event.type==='node.merge_conflict'||event.type==='plan.failed';
    const attention=event.type==='approval.requested'||event.type==='approval.decided'&&event.decision!=='approve'||
      event.type==='review.escalated'||event.type==='review.verdict'&&event.verdict!=='approved'||
      event.type==='node.interrupted'||event.type==='supervisor.delivery.ready';
    const level:Level=error?'error':attention?'attention':event.type==='node.started'||event.type==='run.resumed'||event.type==='plan.started'||event.type==='plan.checking'?'live':
      ['node.completed','node.published','node.merged','run.completed','approval.decided','review.verdict','supervisor.command'].includes(event.type)?'good':'neutral';
    // Plan failures and delivery confirmations already have a dedicated system
    // entry. Other actionable boundaries must not be buried inside the log.
    const notice=(error||attention||event.type==='approval.decided'||event.type==='review.verdict'&&!!event.issues?.length)&&event.type!=='plan.failed'&&event.type!=='supervisor.delivery.ready';
    const [label,...extra]=status.split('\n');
    const reason=event.type==='node.failed'||event.type==='node.interrupted'||event.type==='node.merge_conflict'||event.type==='approval.decided'?event.reason:undefined;
    const detail=[reason,...extra,warning.replace(/^ · /,'')].filter(Boolean).join('\n');
    const entry:FlowEntry={id:'flow-'+index,journalOrder:index,at:event.at,type:event.type,level,
      ...(nodeId&&{nodeId,title:node?.title??nodeId}),...(actor&&{actor}),
      label:event.type==='node.failed'?'执行失败':label!,...(detail&&{detail}),...(notice&&{notice:true})};
    return {entry,legacyLine};
}

/** Pure read projection: all trials come from existing durable boundaries. No
 * synthetic PM messages, second append, provider calls, migration or new timer. */
export function pmFlowProjection(run:RunFacts,events:readonly OrchestratorEvent[],conversation:ConversationEntry[]) {
  if(!run.supervisor)return {conversation};
  const entries:FlowEntry[]=[],legacy:Legacy[]=[],hidden=new Set<number>(),notices:ConversationEntry[]=[];
  const failedTools=new Map<string,FailedTools>();
  const attempts=new Map<string,Extract<OrchestratorEvent,{type:'node.started'}>['dispatch']>();
  const chatByOrder=new Map(conversation.map(c=>[c.journalOrder,c]));
  let candidates:Array<{entry:FlowEntry;legacyLine:string}>=[],order=-1;
  for(let i=0;i<events.length;i++){
    const event=events[i]!;
    if(event.runId!==run.id)continue;
    order++;
    if(event.type==='orchestrator.message'){
      if(event.role==='orchestrator' && event.text.startsWith(prefix) && !event.supervisorAction&&!event.interrupt&&!event.feedbackNodeId&&!event.visualChoice){
        const at=Date.parse(event.at);
        // An untagged old reply is moved ONLY when its entire batch equals the
        // recent host events, in order and in the original timer window. Never
        // match on its prefix alone; never reuse evidence for a second reply.
        const near=candidates.filter(x=>{const age=at-Date.parse(x.entry.at);return age>=0&&age<=2200;});
        for(let j=0;j<near.length;j++){
          const batch=near.slice(j);
          if(at-Date.parse(batch[0]!.entry.at)<350)continue;
          if(Date.parse(batch.at(-1)!.entry.at)-Date.parse(batch[0]!.entry.at)>650)continue;
          const keyed=new Map(batch.map(x=>[(x.entry.nodeId??'run')+':'+x.entry.type,x]));
          const rows=[...keyed.values()],suffix=rows.length>8?'\n共 '+rows.length+' 项变动，完整记录见事件流。':'';
          const matches=(prior:boolean)=>prefix+rows.slice(-8).map(x=>prior&&x.entry.type==='review.escalated'
            ?x.legacyLine.replace(/审查尚未通过，可在节点中查看研判依据。$/,'需要处理：未通过审查。请在节点中交给编排器返工，不能直接批准。')
            :x.legacyLine).join('\n')+suffix===event.text;
          if(!matches(false)&&!matches(true))continue;
          const msg=chatByOrder.get(order);
          if(msg?.role==='orchestrator'&&msg.text===event.text){
            hidden.add(order);legacy.push({id:msg.id,at:event.at,text:event.text,sources:batch.map(x=>x.entry.id)});
          }
          break;
        }
      }
      candidates=[];continue;
    }
    if(event.type==='node.reset'||event.type==='node.started'){
      failedTools.delete(event.nodeId);
      if(event.type==='node.started')attempts.set(event.nodeId,event.dispatch);else attempts.delete(event.nodeId);
    }else if(event.type==='agent.output'&&event.nodeId&&event.kind==='tool'&&event.toolPhase==='tool_failed'){
      const tools=failedTools.get(event.nodeId)??new Map<string,string>();
      const key=event.toolCallId?JSON.stringify([event.callId,event.toolCallId]):String(order);
      tools.delete(key);tools.set(key,safeToolName(event.toolName)?.toLowerCase()??'工具');failedTools.set(event.nodeId,tools);
    }
    const item=project(run,event,i,failedTools,attempts);
    if(!item)continue;
    const e=item.entry;e.journalOrder=order;e.id='flow-'+order;
    entries.push(e);
    // Bound work even on runs with millions of non-chat events.
    const at=Date.parse(e.at);candidates=candidates.filter(x=>at-Date.parse(x.entry.at)<=2200);candidates.push(item);
    const previous=entries.at(-2);
    if(e.notice&&!(e.type==='review.escalated'&&previous?.type==='review.verdict'&&previous.notice&&previous.nodeId===e.nodeId&&previous.at===e.at))notices.push({id:'notice-'+e.id,journalOrder:order,at:e.at,role:'system',tone:e.level==='good'?'success':'warning',
      text:[e.title,e.label].filter(Boolean).join(' · ')+(e.detail?'\n'+e.detail:'')});
  }
  const chat=conversation.filter(c=>c.journalOrder===undefined||!hidden.has(c.journalOrder)).concat(notices)
    .sort((a,b)=>a.at.localeCompare(b.at)||(a.journalOrder??-1)-(b.journalOrder??-1));
  return {conversation:chat,flowMonitor:{entries,legacy}};
}
