import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import {PmTimeline} from '../src/components/run/PmTimeline';
import {PendingAmendment} from '../src/components/run/PendingAmendment';
import {confirmPmAmendment,type PmAmendment} from '../src/lib/run-supervisor';
import {pmTimeline} from '../src/lib/pm-timeline';
import {mergeRunEvents} from '../src/lib/live-run-output';
import type {ConversationEntry,WorkflowEvent} from '../src/types/workflow';
const at=(t:string)=>'2026-12-21T'+t+'+08:00';
const ev=(id:string,when:string,kind:WorkflowEvent['kind'],message:string,extra:Partial<WorkflowEvent>={}):WorkflowEvent=>
  ({id,at:at(when),type:'agent',message,kind,...extra});
const chat=(id:string,when:string,role:ConversationEntry['role'],text:string):ConversationEntry=>({id,at:at(when),role,text});

it('interleaves all turns with their real millisecond timestamps, including older planning and the last refusal',()=>{
  const publicRows=[
    ev('plan','19:25:01.573','text','早期规划'),
    ev('a','19:28:02.322','text','首轮模型提议',{callId:'a'}),
    ev('b','19:29:15.001','text','次轮模型提议',{callId:'b'}),
    ev('c','19:29:51.321','text','第三轮模型提议',{callId:'c'}),
    ev('d','19:30:35.302','text','末轮模型提议',{callId:'d'}),
  ];
  const messages=[
    chat('1','19:27:47.147','user','新增选择排序'),chat('2','19:28:02.868','orchestrator','结构校验失败 1'),
    chat('3','19:29:05.001','user','没有看到图改变'),chat('4','19:29:16.001','orchestrator','结构校验失败 2'),
    chat('5','19:29:39.001','user','你倒是改啊'),chat('6','19:29:52.001','orchestrator','结构校验失败 3'),
    chat('7','19:30:27.073','user','直接做'),chat('8','19:30:35.861','orchestrator','主 Agent 建议：已把选择排序加入\n服务端结果：命令未应用，需要确认')
  ];
  const html=renderToStaticMarkup(<PmTimeline run={{conversation:messages,events:publicRows,supervisorEnabled:true}}/>);
  const wanted=['早期规划','新增选择排序','首轮模型提议','结构校验失败 1','没有看到图改变','次轮模型提议','结构校验失败 2','你倒是改啊','第三轮模型提议','结构校验失败 3','直接做','末轮模型提议','命令未应用，需要确认','查看当时的模型建议（非执行回执）','已把选择排序加入'];
  wanted.forEach((value,i)=>expect(html.indexOf(value)).toBeGreaterThan(i?html.indexOf(wanted[i-1]!):-1));
  expect(html).not.toMatch(/尚无已记录的 PM 工具调用|data-pm-fold="turn"/);
});

it('preserves journal order for tied timestamps, scopes actual tool details, and deduplicates replay and planning outputs',()=>{
  const t='19:30:27.073';
  const items=[{...chat('u',t,'user','插话'),journalOrder:3},{...chat('sys',t,'system','拆解开始'),journalOrder:0,
    outputs:[{id:'legacy',at:at(t),kind:'tool',text:'RAW_ARG',toolName:'read'}]}];
  const events=[
    ev('text',t,'text','上一轮',{journalOrder:1}),
    ev('tool',t,'tool','RAW_ARG',{journalOrder:2,toolName:'read',toolPhase:'tool_completed'}),
    ev('text2',t,'text','下一轮',{journalOrder:4}),
    ev('node',t,'tool','NODE_ONLY',{nodeId:'executor',toolName:'node_only'}),
    ev('private',t,'thinking','CHAIN'),
    ev('receipt',t,undefined,'',{type:'stage',journalOrder:5,supervisorReceipt:{kind:'amend',actor:'pm',nodeIds:['sort'],graphVersion:2}}),
  ];
  const get=(evs:WorkflowEvent[])=>renderToStaticMarkup(<PmTimeline run={{conversation:items,events:evs}}/>);
  const snapshot=get(mergeRunEvents(events,[])),live=get(mergeRunEvents(events.slice(0,2),events));
  expect(snapshot).toBe(live);
  expect((snapshot.match(/data-tool-event="tool_completed"/g)||[]).length).toBe(1);
  for(const text of ['RAW_ARG','NODE_ONLY','CHAIN','node_only','展开拆解过程'])expect(snapshot).not.toContain(text);
  expect(pmTimeline(items,events).map(row=>row.kind==='chat'?row.entry.id:row.event.id)).toEqual(['sys','text','tool','u','text2','receipt']);
  expect(snapshot).toContain('服务端已执行');
  expect(snapshot).toContain('图 v2');
});

it('renders exact proposals without auto-applying; confirms only the bound proposal/version',async()=>{
  const proposal:PmAmendment={proposalId:'p/1',expectedGraphVersion:9,command:{kind:'amend',reason:'请求需要确认',operations:[
    {kind:'update',nodeId:'integrate',patch:{dependsOn:['sort'],files:['src/selection.ts']}}
  ]}};
  const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('{"ok":true}'));
  try {
    const view=(version:number)=>renderToStaticMarkup(<PendingAmendment runId="r" version={version} proposal={proposal} onRefresh={()=>{}}/>);
    expect(view(9)).toContain('任务图尚未修改');
    expect(view(9)).toContain('src/selection.ts');
    expect(view(10)).toMatch(/<button[^>]*disabled/);
    expect(fetch).not.toHaveBeenCalled();
    await confirmPmAmendment('r','p/1',9);
    expect(fetch.mock.calls[0]![0]).toBe('/api/runs/r/supervisor/proposals/p%2F1/confirm');
    expect(fetch.mock.calls[0]![1]?.body).toBe('{"expectedGraphVersion":9}');
  }finally{fetch.mockRestore();}
});
