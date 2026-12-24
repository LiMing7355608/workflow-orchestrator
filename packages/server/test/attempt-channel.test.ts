import {randomUUID} from 'node:crypto';
import {PassThrough} from 'node:stream';
import Fastify, {type LightMyRequestResponse} from 'fastify';
import {expect,it,vi} from 'vitest';
import {DEFAULT_AGENT_PROFILES,type AgentRunRequest,type AgentRunner,type AgentRunResult} from '@orchestrator/core';
import {AttemptChannels, registerAttemptRoutes} from '../src/attempt-channel.js';
import {resolveExecutable} from '../src/probe.js';
import {CodexAppServerRunner,CodexAppServerWire} from '../src/runners/codex.js';

vi.mock('../src/probe.js',()=>({resolveExecutable:vi.fn()}));

const done:AgentRunResult={ok:true,exitCode:0,output:'finished'};
const req=(attemptId:string,agentId='codex'):AgentRunRequest=>({instructionAttemptId:attemptId,runId:'r',nodeId:'work',
  agentId,bin:'fixture',cwd:'.',argv:[],timeoutMs:10000,policy:'default'});
function hold(){let release!:()=>void;return {wait:new Promise<void>(resolve=>{release=resolve;}),release:()=>release()};}
const url='/api/runs/r/nodes/work/instructions';
function fixture(agentId='codex'){
  const rows:object[]=[], run={id:'r',supervisor:{},nodes:{work:{id:'work',type:'implement',startedAt:'start',agentId}},
    pausedAt:undefined as string|undefined, completedAt:undefined as string|undefined};
  const store={snapshot:{runs:{r:run}},eventsForRun:()=>rows,emit:async(e:object)=>{rows.push(e);},recoveryIssue:()=>undefined};
  const make=()=>{
    const app=Fastify(),channels=new AttemptChannels(500);
    const routes=registerAttemptRoutes(app,{store:store as unknown as Parameters<typeof registerAttemptRoutes>[1]['store'],channels,
      real:true,now:()=>new Date().toISOString(),resolveProfile:id=>DEFAULT_AGENT_PROFILES.find(p=>p.id===id)});
    return {app,channels,routes};
  };
  return {...make(),make,run,rows};
}
const pm=(routes:ReturnType<typeof registerAttemptRoutes>,payload:{attemptId:string;requestId:string;text:string})=>
  routes.send({runId:'r',nodeId:'work',...payload},'supervisor');
const post=async(app:ReturnType<typeof Fastify>,payload:object):Promise<LightMyRequestResponse>=>app.inject({method:'POST',url,payload});

it('native turn/steer is acknowledged only by a matching reply from the current stdio turn',async()=>{
  const {app,routes,channels,rows,make}=fixture();
  const input=new PassThrough(),output=new PassThrough(),stop=hold(),nativeCalls:object[]=[];
  const native:AgentRunner={run:async(req,emit)=>{
    const wire=new CodexAppServerWire({input,output,threadParams:{},onLine:emit,onInstructionChannel:req.onInstructionChannel});
    const respond=(frame:object)=>input.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
    output.on('data',(data:Buffer)=>{
      const m=JSON.parse(data.toString());if(m.id==null)return;
      if(m.method==='turn/steer'){
        nativeCalls.push(m.params);
        setImmediate(()=>respond({id:m.id,result:{turnId:m.params.input[0].text==='wrong'?'wrong':'turn-1'}}));return;
      }
      const result=m.method==='thread/start'?{thread:{id:'th-1'}}:m.method==='turn/start'?{turn:{id:'turn-1'}}:{};
      respond({id:m.id,result});
    });
    try{
      const s=AbortSignal.timeout(5000);
      wire.start();await wire.initialize(s);await wire.startThread('.',s);
      const t=wire.runTurn('fixture',s);
      await stop.wait;
      respond({method:'item/completed',params:{threadId:'th-1',turnId:'turn-1',
        item:{id:'ans',type:'agentMessage',text:'ok',phase:'final_answer'}}});
      respond({method:'turn/completed',params:{threadId:'th-1',turn:{id:'turn-1',status:'completed'}}});
      await t;return done;
    }finally{wire.close();input.end();output.end();}
  }};
  const attemptId=randomUUID(),run=channels.wrap(native).run(req(attemptId),()=>{});
  try{
    await vi.waitFor(()=>expect(routes.inspect({runId:'r',nodeId:'work'}).active?.ready).toBe(true));
    const payload={attemptId,requestId:randomUUID(),text:'only this turn'};
    expect((await post(app,payload)).json()).toMatchObject({error:'pm_dialogue_only'});
    expect(nativeCalls).toHaveLength(0);
    const [a,b]=await Promise.all([pm(routes,payload),pm(routes,payload)]);
    expect(a).toMatchObject({status:'acknowledged',attemptId,actor:'supervisor'});expect(b).toEqual(a);
    expect(nativeCalls).toEqual([{threadId:'th-1',expectedTurnId:'turn-1',input:[{type:'text',text:payload.text,text_elements:[]}]}]);
    await expect(pm(routes,{...payload,text:'different'})).rejects.toMatchObject({code:'request_id_conflict'});
    expect((await pm(routes,{...payload,requestId:randomUUID(),text:'wrong'})).status).toBe('unconfirmed');
    expect((await post(app,{...payload,actor:'supervisor'})).json()).toMatchObject({error:'pm_dialogue_only'});
    expect(JSON.stringify(rows)).not.toContain(payload.text);
    expect((await app.inject(url)).body).not.toMatch(/fingerprint|only this turn/);
    const restarted=make();
    try{
      expect((await restarted.app.inject(url)).json().active).toBeNull();
      expect(await pm(restarted.routes,payload)).toEqual(a);
      expect((await pm(restarted.routes,{...payload,requestId:randomUUID()})).status).toBe('expired');
    }finally{await restarted.app.close();}
  }finally{stop.release();await run;await app.close();}
});

it('keeps unsupported OpenCode routable, never uses another call or resumes to claim receipt',async()=>{
  const {app,run,channels,routes}=fixture('opencode'),first=hold(),next=hold();
  const deliver=vi.fn(async()=> 'acknowledged' as const);
  const wrap=(gate:ReturnType<typeof hold>)=>channels.wrap({run:async(req)=>{req.onInstructionChannel?.(deliver);await gate.wait;return done;}});
  const old=randomUUID(),fresh=randomUUID(),q1=wrap(first).run(req(old,'opencode'),()=>{});
  const payload={attemptId:old,requestId:randomUUID(),text:'hello'};
  const q2=wrap(next).run(req(fresh,'opencode'),()=>{});
  try{
    expect((await app.inject(url)).json()).toMatchObject({capability:'unsupported',active:{attemptId:fresh,ready:false}});
    expect((await pm(routes,payload)).status).toBe('expired');
    first.release();await q1;
    expect(routes.inspect({runId:'r',nodeId:'work'}).active?.attemptId).toBe(fresh);
    expect((await pm(routes,{...payload,attemptId:fresh,requestId:randomUUID()})).status).toBe('unsupported');
    run.pausedAt='now';
    await expect(pm(routes,{...payload,attemptId:fresh,requestId:randomUUID()})).rejects.toMatchObject({code:'run_paused'});
    expect(deliver).not.toHaveBeenCalled();
  }finally{first.release();next.release();await Promise.all([q1,q2]);await app.close();}
});

it('does not replay a pending delivery after a crash, or confuse timeout with confirmed delivery',async()=>{
  const {app,rows,make,channels,routes}=fixture(),attemptId=randomUUID(),requestId=randomUUID(),gate=hold();
  let received=0;
  const active=channels.wrap({run:async r=>{r.onInstructionChannel?.(async()=>{received++;await gate.wait;return 'acknowledged';});await gate.wait;return done;}});
  const run=active.run(req(attemptId),()=>{});
  try{
    const body={attemptId,requestId,text:'bounded'};
    const result=pm(routes,body);
    await vi.waitFor(()=>expect(received).toBe(1));
    const restarted=make();
    try{
      expect(rows).toHaveLength(1);
      expect((await pm(restarted.routes,body)).status).toBe('unconfirmed');
    }finally{await restarted.app.close();}
    expect((await result).status).toBe('unconfirmed');
    expect(rows).toHaveLength(2);expect(received).toBe(1);
  }finally{gate.release();await run;await app.close();}
});

it.each(['supported','method-not-found'] as const)('real runner child stdio and PM instruction delivery: %s peer',async(mode)=>{
  // Spawn the actual runner entry point, replacing only the executable lookup with an offline
  // protocol peer. This exercises the child pipes and runner lifecycle without a model account.
  const script=`
    const send=o=>console.log(JSON.stringify({jsonrpc:'2.0',...o}));
    if (JSON.stringify(process.argv.slice(1))!=='["app-server","--stdio"]') process.exit(3);
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {method,id,params:p}=JSON.parse(line);
      if(id==null)return;
      if(method==='initialize')return send({id,result:{}});
      if(method==='thread/start')return send({id,result:{thread:{id:'peer-th'}}});
      if(method==='turn/start')return send({id,result:{turn:{id:'peer-tu'}}});
      if(method==='turn/steer' && p.threadId==='peer-th' && p.expectedTurnId==='peer-tu' && p.input[0].text==='message'){
        if (${JSON.stringify(mode)}==='supported')send({id,result:{turnId:'peer-tu'}});
        else send({id,error:{code:-32601,message:'method not found'}});
        return setTimeout(()=>{
          send({method:'item/completed',params:{threadId:'peer-th',turnId:'peer-tu',item:{id:'i',type:'agentMessage',phase:'final_answer',text:'peer done'}}});
          send({method:'turn/completed',params:{threadId:'peer-th',turn:{id:'peer-tu',status:'completed'}}});
        },40);
      }
      send({id,error:{code:-32602,message:'unexpected request'}});
    });
  `;
  vi.mocked(resolveExecutable).mockResolvedValue({command:process.execPath,prefixArgs:['-e',script,'--'],path:process.execPath});
  const {app,channels,routes}=fixture(),attemptId=randomUUID(),abort=new AbortController();
  const info=()=>routes.inspect({runId:'r',nodeId:'work'});
  expect(info()).toMatchObject({capability:'negotiated',active:null});
  const run=channels.wrap(new CodexAppServerRunner()).run({...req(attemptId),prompt:'fixture prompt',argv:['fixture prompt'],signal:abort.signal},()=>{});
  try {
    await vi.waitFor(()=>expect(info().active?.ready).toBe(true),{timeout:4000,interval:10});
    const payload={requestId:randomUUID(),attemptId,text:'message'};
    expect((await pm(routes,payload)).status).toBe(mode==='supported'?'acknowledged':'unsupported');
    if(mode==='method-not-found')expect(info().capability).toBe('unsupported');
    expect(await run).toMatchObject({ok:true,output:'peer done'});
    expect(info().active).toBeNull();
    expect((await pm(routes,{...payload,requestId:randomUUID()})).status).toBe('expired');
  } finally {abort.abort();await run;await app.close();}
},10000);
