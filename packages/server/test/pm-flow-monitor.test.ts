import {describe,it,expect} from 'vitest';
import {deriveConversation,newSupervisorFacts,type RunFacts,type OrchestratorEvent as Ev} from '@orchestrator/core';
import {pmFlowProjection} from '../src/pm-flow-monitor.js';
const id='abc', node=(id:string)=>({id,title:id.toUpperCase(),agentId:'cli',type:'implement',dependsOn:[],files:[],description:'',acceptance:[],attempts:0,maxAttempts:3} as const);
const run={id,goal:'原始需求',createdAt:'2026-01-01T00:00:00.000Z',supervisor:newSupervisorFacts(),nodes:{a:node('a'),b:node('b')},nodeOrder:['a','b']} as unknown as RunFacts;
const at=(ms:number)=>new Date(Date.UTC(2026,0,1)+ms).toISOString();
const ev=(ms:number,data:Record<string,unknown>)=>({runId:id,at:at(ms),...data}) as Ev;
const text='流程监控 · A · cli · 开始执行',msg=(ms:number,role:string,text:string,extra={})=>ev(ms,{type:'orchestrator.message',role,text,...extra});
const project=(events:Ev[])=>pmFlowProjection(run,events,deriveConversation(run,events));
describe('PM flow channel',()=>{
it('replays only the exact old timer batch once, without destroying the physical rows',()=>{
  const journal=[ev(0,{type:'node.started',nodeId:'a'}),msg(402,'orchestrator',text),msg(425,'orchestrator',text),
    ev(950,{type:'node.published',nodeId:'a',commit:'abcdef019999'}),msg(1356,'orchestrator','流程监控 · A · cli · 已发布 12345678'),
    msg(2222,'user',text),ev(3000,{type:'node.started',nodeId:'a'}),msg(3410,'orchestrator',text,{supervisorAction:{kind:'answer',phase:'validated',requestId:'p'}}),
    ev(5500,{type:'node.started',nodeId:'a'}),msg(9900,'orchestrator',text),msg(10100,'orchestrator','流程监控 · 这是我的建议')];
  const original=structuredClone(journal);const {flowMonitor:f,conversation:c}=project(journal);
  expect(journal).toEqual(original);expect(f!.legacy).toHaveLength(1);expect(f!.legacy[0]).toMatchObject({at:at(402),sources:['flow-0']});
  expect(c.filter(x=>x.role==='user'&&x.text===text)).toHaveLength(1);
  expect(c.filter(x=>x.role==='orchestrator')).toHaveLength(5);expect(c.find(x=>x.supervisorAction)).toBeTruthy();
  expect(project(journal)).toEqual({flowMonitor:f,conversation:c});
});
it('keeps source order across parallel starts and release; routes real errors, human approval and PM judgment separately',()=>{
  const pub=ev(2100,{type:'node.published',nodeId:'b',commit:'c0ffee0100'});
  const rows=[ev(0,{type:'node.started',nodeId:'a'}),ev(80,{type:'node.started',nodeId:'b'}),msg(410,'orchestrator',text+'\nB · cli · 开始执行'),pub,
    ev(2200,{type:'node.completed',nodeId:'b'}),ev(2500,{type:'node.failed',nodeId:'a',reason:'交付缺少实测文件'}),
    ev(3700,{type:'approval.requested',record:{nodeId:'b',id:'approval'}}),
    msg(3800,'orchestrator','请补充测试，再验收。')];
  const {flowMonitor:f,conversation:c}=project(rows);expect(f!.entries.map(e=>e.label)).toEqual(['开始执行','开始执行','已发布 c0ffee01','已完成','执行失败','等待人工审批']);
  expect(f!.legacy[0]?.sources).toHaveLength(2);expect(c.filter(m=>m.role==='orchestrator').map(m=>m.text)).toEqual(['请补充测试，再验收。']);
  expect(c.filter(x=>x.id.startsWith('notice-flow-')).map(x=>x.text)).toEqual(['A · 执行失败\n交付缺少实测文件','B · 等待人工审批']);
});
it('does not classify cross-run, unsupported, wrong-role, or uncorroborated PM content',()=>{
  const foreign={...ev(100,{type:'node.started',nodeId:'a'}),runId:'other'};
  const out=project([foreign,msg(504,'orchestrator',text),msg(560,'user',text)]);expect(out.flowMonitor!.legacy).toEqual([]);
  expect(out.conversation.slice(-2).map(m=>m.role)).toEqual(['orchestrator','user']);
});
});
