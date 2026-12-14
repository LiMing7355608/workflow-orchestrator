import { compactOutput } from '../../lib/agent-output';
import type { MemberChannel } from '../../lib/api';
import type { WorkflowEvent } from '../../types/workflow';

export type MemberMessage = {id:string;at:string;role:'user'|'agent'|'system';text:string;author?:string;model?:string;interrupted?:boolean;savedPartial?:string};
export type MemberRow = {id:string;at:string;kind:'message'|'reply'|'summary';message:MemberMessage} |
  {id:string;at:string;kind:'activity';items:Array<{id:string;at:string;text:string}>};
export const channelKey=(c:MemberChannel)=>c.kind+':'+c.id;
// Unsent text lives only for the lifetime of the open dialog. Never move a
// draft across a reassignment, a role / task switch, or a different run.
export function memberDraftKey(runId:string, memberId:string, channel:MemberChannel) {
  return JSON.stringify([runId, memberId, channel.kind, channel.id]);
}
export function chooseMemberChannel(channels:MemberChannel[], selected:string, preferredNodeId?:string) {
  return channels.find(c=>channelKey(c)===selected) ??
    channels.find(c=>c.kind==='node'&&c.id===preferredNodeId) ?? channels.find(c=>c.available) ?? channels[0];
}
export function memberRows(channel:MemberChannel, messages:MemberMessage[], events:WorkflowEvent[], member?:{id:string;label:string}):MemberRow[]{
  const rows: MemberRow[] = messages.map(m=>({id:'m:'+m.id,at:m.at,kind:'message',message:m}));
  const belongs=(e:WorkflowEvent)=>channel.kind==='node'?e.nodeId===channel.id:e.nodeId?.startsWith('role-'+channel.id+'-');
  // The public event projection exposes the resolved author label, falling back to provider ID.
  // A node may change hands: never relabel another identified author's work as this member's.
  const aliases=member ? new Set([member.id,member.label].map(v=>v.trim().toLowerCase())) : undefined;
  const visible = events.filter(e=>belongs(e) && (!aliases || !e.agent || aliases.has(e.agent.trim().toLowerCase())) && ['text','result','summary','tool','status','error'].includes(e.kind??''));
  for(const e of compactOutput(visible,'message')){
    if(e.kind==='text' || e.kind==='result' || e.kind==='summary'){
      rows.push({id:'e:'+e.id,at:e.at,kind:e.kind==='summary'?'summary':'reply',
        message:{id:e.id,at:e.at,role:'agent',author:e.agent,text:e.message}});
    }else{
      const tool=e.toolName && /^[\p{L}\p{N}_.:/-]{1,48}$/u.test(e.toolName)?e.toolName:'工具';
      const text=e.kind==='tool'?(e.toolPhase==='tool_completed'?'完成：':e.toolPhase==='tool_failed'?'失败：':'调用：')+tool:
        e.kind==='error'?'执行报告错误，请在节点记录中核对。':e.processPhase==='cli_quiet'?'进程存活，暂无新进展':
        e.processPhase==='cli_started'?'进程启动':e.processPhase==='cli_active'?'收到新进展':'运行状态更新';
      rows.push({id:'e:'+e.id,at:e.at,kind:'activity',items:[{id:e.id,at:e.at,text}]});
    }
  }
  const result:MemberRow[]=[];
  for(const row of rows.sort((a,b)=>a.at.localeCompare(b.at))){
    const prev=result.at(-1);
    if(row.kind==='activity' && prev?.kind==='activity') prev.items.push(...row.items);
    else result.push(row);
  }
  return result;
}