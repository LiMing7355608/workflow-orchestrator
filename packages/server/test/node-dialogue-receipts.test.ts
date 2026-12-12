import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type { AgentRunner } from '@orchestrator/core';
import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';

it('returns the same node dialogue receipt after a lost response, double submission and service restart', async () => {
  const root=await mkdtemp(join(tmpdir(),'workflow-node-receipt-'));
  vi.stubEnv('AGENT_RUNNER','mock');
  vi.stubEnv('AGENT_WORKSPACE','temp');
  const logPath=join(root,'events.jsonl');
  const runId='run-node-receipt', nodeId='n1', at=new Date().toISOString();
  const url='/api/runs/'+runId+'/nodes/'+nodeId+'/messages';
  const request={requestId:randomUUID(),expectedAgentId:'codex',text:'解释当前任务'};
  let finish!:()=>void;
  const held=new Promise<void>(r=>{finish=r;});
  const dispatch=vi.fn<AgentRunner['run']>(async (_job,chunk)=>{
    await held;
    chunk(JSON.stringify({type:'turn.completed',last_agent_message:'任务答复'})+'\n');
    return {ok:true,output:'任务答复',exitCode:0};
  });
  let ctx:Awaited<ReturnType<typeof buildApp>>|undefined;
  try{
    ctx=await buildApp({logPath,runner:{run:dispatch},logger:false});
    await ctx.store.emit({type:'run.created',runId,at,run:{
      id:runId,title:'会话回执',goal:'使用模拟回答',summary:'',specVersion:'v1',stage:'execute',workspaceRoot:root,createdAt:at,
      nodeOrder:[nodeId],nodes:{[nodeId]:{id:nodeId,title:'实现',description:'演示',type:'implement',agentId:'codex',dependsOn:[],files:[],attempts:0,maxAttempts:2}},
    }});
    const send=(payload:object=request)=>ctx!.app.inject({method:'POST',url,payload});
    const responses=await Promise.all(Array.from({length:5},()=>send()));
    for(const resp of responses)expect(resp.statusCode,resp.body).toBe(202);
    const receipt=responses[0]!.json();
    for(const resp of responses)expect(resp.json()).toEqual(receipt);
    const receiptUrl=url+'/status?requestId='+request.requestId;
    expect((await ctx.app.inject(receiptUrl)).json()).toMatchObject({receipt:{...receipt,phase:'pending'}});
    expect((await send({...request,text:'另一条消息'})).statusCode).toBe(409);
    expect((await send({...request,expectedAgentId:'unrelated'})).statusCode).toBe(409);
    expect((await send({...request,applyOnNextRun:true})).statusCode).toBe(400);
    await vi.waitFor(()=>expect(dispatch).toHaveBeenCalledTimes(1));
    finish();
    await vi.waitFor(async()=>expect((await ctx!.app.inject(receiptUrl)).json()).toMatchObject({pending:false,receipt:{...receipt,phase:'finished'}}));
    const uncertain={...request,requestId:randomUUID(),text:'已落盘但没收到答复'};
    await ctx.store.emit({type:'node.message',runId,nodeId,at,role:'user',text:uncertain.text,dialogueOnly:true,
      dialogueReceipt:{requestId:uncertain.requestId,agentId:uncertain.expectedAgentId}});
    await ctx.app.close();
    ctx=undefined;
    ctx=await buildApp({logPath,runner:{run:dispatch},logger:false});
    expect((await send()).json()).toEqual(receipt);
    expect((await send(uncertain)).statusCode).toBe(202);
    expect((await ctx.app.inject(url+'/status?requestId='+uncertain.requestId)).json()).toMatchObject({
      pending:false, receipt:{requestId:uncertain.requestId,phase:'reply-unconfirmed'},
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(ctx.store.eventsForRun(runId).filter(e=>e.type==='node.message'&&e.role==='user')).toHaveLength(2);
  }finally{
    finish();
    await ctx?.app.close();
    vi.unstubAllEnvs();
    await rm(root,{recursive:true,force:true});
  }
},15_000);
