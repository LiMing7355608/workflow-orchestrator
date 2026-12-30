import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe,expect,it,vi } from 'vitest';
import { pmTimeline,rowKey } from '../src/lib/pm-timeline';
import { PmTimeline } from '../src/components/run/PmTimeline';
import { RunCompletionActions,iterationBaseline } from '../src/components/run/VersionIteration';
import { RunFocus } from '../src/components/run/RunFocus';
import { PanelSurface } from '../src/components/run/OrchestratorPanel';
import { startRunIteration } from '../src/lib/api';
import type { ConversationEntry,WorkflowEvent,WorkflowRunDetail } from '../src/types/workflow';

const at='2026-12-21T14:00:00.000Z';
const event=(id:string,kind:WorkflowEvent['kind'],message:string,journalOrder:number,extra:Partial<WorkflowEvent>={}):WorkflowEvent=>
  ({id,at,type:'agent',kind,message,journalOrder,...extra});
const chat=(id:string,role:ConversationEntry['role'],text:string,journalOrder:number):ConversationEntry=>({id,role,text,journalOrder,at});
const sha='a'.repeat(40),sha2='b'.repeat(40);
const merge={id:'m',type:'route',action:'merge',dependsOn:[],files:[],agent:'host',description:'',attempts:0,finishedAt:at,status:'completed',integrationCommit:sha,
  title:'集成交付',delivery:{revision:'v1',fileCount:0,files:[],removed:[]}} as const;
const run={id:'a',title:'亲本',goal:'需求',summary:'',stage:'execute',status:'completed',nodeCount:1,progress:100,specVersion:'v1',updatedAt:at,
  nodes:[merge],edges:[],events:[],conversation:[],nodeConversations:{},supervisorEnabled:true} as unknown as WorkflowRunDetail;
const view=(el:React.ReactNode)=>renderToStaticMarkup(<StaticRouter location="/runs/a">{el}</StaticRouter>);
describe('PM reading view',()=>{
  it('all actual occurrences including identical text/text/result and repeat replies appear inline in exact journal order',()=>{
    const conversations=[chat('u','user','第一轮',0),chat('p1','orchestrator','未应用：原因甲',4),chat('p2','orchestrator','未应用：原因甲',5),chat('u2','user','第二轮',8)];
    const events=[event('1','text','相同输出',1),event('2','text','相同输出',2),event('3','result','相同输出',3),
      event('t','tool','SECRET',6,{toolName:'read',toolPhase:'tool_completed'}),event('t2','tool','SECRET',7,{toolName:'grep',toolPhase:'tool_failed'}),
      event('hidden','thinking','PRIVATE',9),event('long','summary','a'.repeat(701),10)];
    const before=JSON.stringify({events,conversations});
    const rows=pmTimeline(conversations,events);
    expect(rows.map(rowKey)).toEqual(['chat:u','activity:1','activity:2','activity:3','chat:p1','chat:p2','activity:t','activity:t2','chat:u2','activity:long']);
    expect(JSON.stringify({events,conversations})).toBe(before);
    const html=view(<PmTimeline run={{conversation:conversations,events}} active/>);
    expect(html.match(/data-pm-record=/g)).toHaveLength(rows.length);
    expect(html).not.toMatch(/全部展开|全部折叠|公开记录 10 条|回合 [0-9]+|data-pm-fold="(?:turn|repeat|tools|long)"|展开全文/);
    expect(Array.from(html.matchAll(/data-pm-record="([^"]+)"/g),m=>m[1])).toEqual(rows.map(rowKey));
    expect(html).toContain('工具已完成：read');expect(html).toContain('工具失败：grep');expect(html).toContain('a'.repeat(701));
    expect(html).not.toMatch(/SECRET|PRIVATE/);
  });
  it('retains each public fragment across private-tag and interleaved structured streams',()=>{
    const events=[event('1','text','甲<th',1,{callId:'tag'}),event('2','text','ink>HIDDEN',2,{callId:'tag'}),
      event('3','text','</think>乙',3,{callId:'tag'}),event('4','text','{"reasoning":"',4,{callId:'json'}),
      event('5','tool','RAW',5,{toolName:'read'}),event('6','text','PRIVATE_TOKEN","summary":"可见"}',6,{callId:'json'}),
      event('7','text','另一条公开发言',7,{callId:'json'})];
    const rows=pmTimeline([],events);
    expect(rows.map(rowKey)).toEqual(events.map(e=>'activity:'+e.id));
    expect(rows.filter(r=>r.kind==='activity').map(r=>r.publicText??r.event.message)).toEqual([
      '甲','此记录无可展示的公开正文。','乙','结构化输出片段（仅展示可还原的公开正文）','RAW','模型回复\n\n可见','另一条公开发言']);
    const html=view(<PmTimeline run={{conversation:[],events}}/>);
    expect(html).not.toMatch(/HIDDEN|PRIVATE_TOKEN|RAW/);
  });
  it('never leaks private fields from legacy structured chunks across record boundaries',()=>{
    const events=[event('1','text','{"reasoning":"',0),event('2','text','PRIVATE_TOKEN',1),event('3','text','","summary":"公开结论"}',2)];
    const html=view(<PmTimeline run={{conversation:[],events}}/>);
    expect(html.match(/data-pm-record=/g)).toHaveLength(3);expect(html).toContain('公开结论');expect(html).not.toContain('PRIVATE_TOKEN');
  });
});
describe('start next round',()=>{
  const props={onNode:()=>{},onView:()=>{}};
  it('shows two explicit entrances only after completion; pending delivery is still the current run',()=>{
    expect(view(<RunFocus run={run} showActions {...props}/>)).toMatch(/查看交付[\s\S]*data-next-round/);
    const panel=(r:WorkflowRunDetail)=>view(<PanelSurface run={r} onRunChanged={()=>{}} onClose={()=>{}}/>);
    expect(panel(run)).toContain('data-next-round');expect(panel(run)).not.toContain('发送给编排器');
    const waiting={...run,status:'waiting_for_boss' as const,supervisorAwaitingConfirmation:true};
    expect(view(<RunFocus run={waiting} showActions {...props}/>)).not.toContain('data-next-round');
    expect(panel(waiting)).toContain('可在本轮追加任务');expect(panel(waiting)).not.toContain('data-next-round');
  });
  it('pins the latest genuine merge receipt; never falls back to a task publication or the previous generation base SHA',async()=>{
    const later={...run.nodes[0]!,id:'m2',integrationCommit:sha2,finishedAt:'2026-12-22T00:00:00Z'};
    const parent={...run,nodes:[later,...run.nodes],iteration:{parentRunId:'older',generation:2,baseCommit:'c'.repeat(40)}};
    expect(iterationBaseline(parent)?.commit).toBe(sha2);
    expect(iterationBaseline({...run,nodes:[{...later,integrationCommit:undefined,publishedCommit:sha2}]})).toBeUndefined();
    const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('{"id":"child"}'));
    try {
      view(<RunCompletionActions run={parent}/>);expect(fetch).not.toHaveBeenCalled();
      await startRunIteration(parent.id,' 新需求 ',iterationBaseline(parent)?.commit);
      expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({iterateFrom:'a',goal:'新需求',title:'新需求',expectedIterationCommit:sha2,supervisorEnabled:true});
    }finally{fetch.mockRestore();}
  });
});
