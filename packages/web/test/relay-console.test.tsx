import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import {RelayConsole,type RelayMember} from '../src/components/monitor/RelayConsole';
import {concurrentTasks,intervalEvidence,leadJob,relayWindow,taskEvidence,type RelayJob} from '../src/components/monitor/relay-model';
import type {MonitorTask} from '../src/components/monitor/monitor-data';
import type {AgentInterval} from '../src/types/operations';
import type {WorkflowNode} from '../src/types/workflow';

const at='2026-12-20T08:00:00Z';
const call=(p:Partial<AgentInterval>={}):AgentInterval=>({id:'c',runId:'r',nodeId:'n',runTitle:'x',agentId:'codex',agentLabel:'Codex',role:'implement',title:'检查',description:'',startedAt:at,status:'running',...p});
const node=(p:Partial<WorkflowNode>={}):WorkflowNode=>({id:'n',agentId:'codex',agent:'Codex',type:'implement',title:'检查',status:'running',startedAt:at,dependsOn:[],files:[],...p} as WorkflowNode);
const task=(n?:WorkflowNode):MonitorTask=>({id:'n',title:'x',type:'implement',agentId:'codex',agentLabel:'Codex',dependencies:[],state:'running',statusLabel:'运行中',node:n});
const e=(n:WorkflowNode|undefined,c:AgentInterval[]=[])=>taskEvidence(task(n),'r',c);
const job=(id:string,state:RelayJob['state']='pending',owner=id):RelayJob=>({id,title:'任务 '+id,owner,state,label:state,evidence:{sent:false},onOpen(){}});
const member=(id:string):RelayMember=>({id,role:'成员 '+id,client:'Codex',open(){},state:'pending',label:'待命'});
describe('direction requires a real, same-run, same-person and same-attempt record',()=>{
 it('never promotes planned, skipped or queued work to dispatch/return',()=>{
   expect(e(undefined)).toEqual({sent:false});
   expect(intervalEvidence()).toEqual({sent:false});
   expect(intervalEvidence(call({skipped:true,status:'failed'}))).toEqual({sent:false});
   expect(intervalEvidence(call({queue:{queuedAt:at,reason:'total'},progress:'已排队'}))).toEqual({sent:false});
   expect(e(node({startedAt:undefined,status:'ready'}),[call({status:'completed'})])).toEqual({sent:false});
 });
 it('requires the exact dispatch timestamp and agent; manual completion is not a received result',()=>{
   const stamp=new Date(Date.parse(at)-2000).toISOString();
   const receipt=(when:string,aid:string)=>({at:when,agentId:aid} as WorkflowNode['dispatch']);
   expect(e(node({dispatch:receipt(at,'codex')}))).toMatchObject({sent:true,returned:undefined});
   expect(e(node({dispatch:receipt(stamp,'codex')}))).toMatchObject({sent:false,returned:undefined});
   expect(e(node({dispatch:receipt(at,'other')}))).toMatchObject({sent:false,returned:undefined});
   expect(e(node({status:'completed',completion:{actor:'human',mode:'manual',at} as unknown as WorkflowNode['completion']}))).toMatchObject({sent:false,returned:undefined});
   expect(e(node({status:'completed',completion:{actor:'agent',mode:'agent',at} as WorkflowNode['completion']}))).toMatchObject({returned:'result',at});
 });
 it('keeps launch, progress, failure and successful result separate',()=>{
   expect(intervalEvidence(call())).toMatchObject({sent:true,returned:undefined});
   expect(intervalEvidence(call({progress:'CLI 子进程已启动。'}))).toMatchObject({sent:true,returned:undefined});
   expect(intervalEvidence(call({status:'running',progress:'整理回执'}))).toMatchObject({returned:'progress'});
   expect(intervalEvidence(call({status:'failed',error:'无法运行'}))).toMatchObject({returned:'failure'});
   expect(intervalEvidence(call({status:'completed'}))).toMatchObject({returned:'result'});
 });
 it('rejects other runs, roles, attempts, nodes, providers and obsolete active records',()=>{
   const early=new Date(Date.parse(at)-5000).toISOString();
   for(const c of [call({nodeId:'q'}),call({agentId:'other'}),call({runId:'q'}),call({role:'review'}),call({startedAt:early})]){
     expect(e(node(),[{...c,status:'completed'}])).toMatchObject({sent:false,returned:undefined});
   }
   expect(e(node({interruptedAt:at}),[call({progress:'旧进度'})])).toMatchObject({sent:false,returned:undefined});
 });
});
describe('actual parallel attempts',()=>{
 it('counts no planned, queued, skipped, stale, finished or wrong-agent attempts',()=>{
   const n=node(),second={...n,id:'other',agentId:'opencode'};
   const t=task(n),u={...task(second),id:'other',agentId:'opencode'};
   const a=call(),b=call({id:'second',nodeId:'other',agentId:'opencode'});
   expect(concurrentTasks([t,u],'r',[a,b])).toEqual([t,u]);
   expect(concurrentTasks([t,u],'r',[a,{...b,queue:{queuedAt:at,reason:'model'}}])).toEqual([t]);
   expect(concurrentTasks([t,u],'r',[a,{...b,status:'completed'}])).toEqual([t]);
   expect(concurrentTasks([t,u],'r',[a,{...b,agentId:'unrelated'}])).toEqual([t]);
   expect(concurrentTasks([t,u],'r',[a,{...b,runId:'elsewhere'}])).toEqual([t]);
   expect(concurrentTasks([t,{...u,state:'waiting'}],'r',[a,b])).toEqual([t]);
   expect(concurrentTasks([t,{...u,node:{...second,startedAt:'2026-12-21T08:00:00Z'}}],'r',[a,b])).toEqual([t]);
   expect(concurrentTasks([t,u],'r',[a,{...b,skipped:true}])).toEqual([t]);
 });
});
describe('focus, unique seats and historical labels',()=>{
 it('does not wander on polling; follows a new task when the old one ends',()=>{
   const a=job('old','running'),b=job('new','running');expect(leadJob([b,a],a.id)).toBe(a);
   expect(leadJob([{...a,state:'completed'},b],a.id)).toBe(b);
 });
 it('never pads a short window, and can bring the last member into view',()=>{
   for(const n of [0,1,2,3,4,5,12])for(const sz of [3,4])for(let i=0;i<Math.max(n,1);i++){
     const all=Array.from({length:n},(_,v)=>v),{seats}=relayWindow(all,i,sz);expect(seats.length).toBe(Math.min(n,sz));
     expect(new Set(seats).size).toBe(seats.length);if(n)expect(seats).toContain(i);
   }
 });
 it('shows reported work on its own record, never on the following pending assignment',()=>{
   const done={...job('回执','completed','a'),evidence:{sent:true,returned:'result' as const,at}};
   const pending=job('未执行','pending','a');
   const html=renderToStaticMarkup(<RelayConsole members={['a','b','c','d','e','f'].map(member)} jobs={[pending,done]} live={false} objective="阅读服务" hub={{title:'编排中枢',client:'本地'}}/>);
   expect(html.match(/class="relay-contact"/g)).toHaveLength(3);
   expect(html.match(/class="relay-worker route-worker"/g)).toHaveLength(6);
   expect(html).toContain('上次回执：任务 回执');expect(html).toContain('模型未记录');
   expect(html).toContain('data-relay-id="回执"');expect(html).not.toContain('data-relay-id="未执行"');
   expect(html).toContain('执行成员');expect(html).toContain('编排中枢');expect(html).toContain('对接席');
 });
});
