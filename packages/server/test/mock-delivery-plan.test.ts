import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';

it('builds a guarded delivery draft in the actual desktop mock path, without dispatching implementation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'workflow-mock-guarded-'));
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  let ctx: Awaited<ReturnType<typeof buildApp>> | undefined;
  try {
    ctx = await buildApp({ logPath: join(dir,'events.jsonl'), logger: false });
    const result = await ctx.app.inject({ method:'POST', url:'/api/runs', payload:{
      title:'模拟草案验收', goal:'用一个订单核验流程验证目标和输出', workspaceRoot:dir,
      reviewPlan:true, requireDeliverables:true,
    }});
    expect(result.statusCode,result.body).toBe(201);
    const id = result.json().id;
    await vi.waitFor(async()=>{
      const plan = await ctx!.app.inject('/api/runs/'+id+'/plan-review');
      expect(plan.statusCode,plan.body).toBe(200);
      const response=plan.json();
      expect(response.dag.nodes).toEqual(expect.arrayContaining([
        expect.objectContaining({type:'implement'}), expect.objectContaining({type:'review'}),
        expect.objectContaining({type:'approval'}), expect.objectContaining({type:'route',action:'merge'}),
      ]));
    }, {timeout:8000,interval:100});
    const facts=(await ctx.app.inject('/api/runs/'+id)).json();
    expect(facts.nodes).toHaveLength(0);
    expect(ctx.store.eventsForRun(id).some(event=>event.type==='node.started'||event.type==='run.frozen')).toBe(false);
  }finally {
    await ctx?.app.close();
    vi.unstubAllEnvs();
    await rm(dir,{recursive:true,force:true});
  }
},12_000);
