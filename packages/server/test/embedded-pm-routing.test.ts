import {mkdtemp,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import type {AgentRunner,AgentRunRequest} from '@orchestrator/core';
import {buildApp,type AppContext} from '../src/app.js';

const graph = { title:'样件交付', nodes:[
  {id:'first',type:'implement',title:'制作样件',agentId:'codex',modelSlot:'I1',files:['first.txt'],deliverables:[{path:'first.txt'}],acceptance:['样件存在'],maxAttempts:1},
  {id:'next',type:'implement',title:'包装样件',agentId:'codex',modelSlot:'I1',dependsOn:['first'],files:['next.txt'],deliverables:[{path:'next.txt'}],acceptance:['包装存在']},
  {id:'check',type:'review',title:'独立核对',agentId:'codex',modelSlot:'R1',dependsOn:['next'],acceptance:['核对样件']},
  {id:'approve',type:'approval',title:'人工批准',dependsOn:['check']},
  {id:'merge',type:'route',action:'merge',title:'交付',dependsOn:['approve']},
] };
function frame(agent:string,text:string) {
  return JSON.stringify(agent==='codex' ? {type:'item.completed',item:{type:'agent_message',text}} :
    agent==='opencode' ? {type:'text',part:{type:'text',text}} : {type:'text',text})+'\n';
}

// Only the final native transport is simulated. Exercise the HTTP UI routes,
// planner, real graph gates, failed task, supervisor queue and durable commands.
it.each(['codex','dsh-acp','mcode','pi','opencode'])('binds planning, blocked work and subsequent PM talk to the same %s model',async agent=>{
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','temp');
  const root=await mkdtemp(join(tmpdir(),'embedded-pm-'));
  vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'work'));vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));
  const calls:AgentRunRequest[]=[];
  const pmModel=agent==='opencode'?'fixture/pm':'fixture-pm';
  const runner:AgentRunner={async run(req,chunk){
    calls.push(req);
    const prompt=req.prompt??req.stdin??'';
    const say=(value:object)=>{const output=JSON.stringify(value);chunk(frame(req.agentId,output)); return {ok:true,exitCode:0,output};};
    if(req.nodeId.startsWith('attempt-'))return say(graph);
    if(req.nodeId.startsWith('check-'))return say({summary:'已核对范围。',findings:[]});
    if(req.nodeId==='supervisor:read-only'){
      const release=prompt.includes('重新查看已授权的包装安排');
      return say({message:release?'建议恢复包装。':'先保留未开始的包装。',command:{kind:release?'release':'hold',nodeIds:['next'],reason:'已核对样件状态'}});
    }
    if(req.nodeId==='first')return {ok:false,exitCode:1,error:'样件数据缺失',output:'PRIVATE_WORKER_STDOUT'};
    return {ok:false,exitCode:1,error:'unexpected fixture call',output:''};
  }};
  let ctx:AppContext|undefined;
  try{
    ctx=await buildApp({logPath:join(root,'trace','events.jsonl'),logger:false,runner});
    const post=(url:string,payload:object)=>ctx!.app.inject({method:'POST',url,payload});
    expect((await post('/api/agents/'+agent+'/enabled',{enabled:true})).statusCode).toBe(200);
    const created=await post('/api/runs',{title:'样件',goal:'处理样件',workspaceRoot:root,plannerAgentId:agent,roleModels:{plan:pmModel},
      modelGrants:{implement:[{agentId:'codex',model:'worker'}],review:[{agentId:'codex',model:'reviewer'}]}});
    expect(created.statusCode,created.body).toBe(201);
    const id=created.json().id as string;
    const url='/api/runs/'+id;
    const facts=()=>ctx!.store.snapshot.runs[id]!;
    await vi.waitFor(()=>expect(facts().planDraft,JSON.stringify(facts().planFailure)).toBeDefined(),{timeout:7000});
    expect(facts().frozenAt).toBeUndefined();
    expect(facts().supervisor).toBeDefined();
    expect(calls.some(req=>req.nodeId==='first')).toBe(false);
    expect((await ctx.app.inject(url+'/supervisor')).json().adapterStatus).toBe('ready');
    const start=await post(url+'/plan-review/approve',{revision:facts().planDraft!.revision});
    expect(start.statusCode,start.body).toBe(200);
    await vi.waitFor(()=>expect(facts().supervisor!.holds.next,JSON.stringify(facts().nodes.first)).toBeTruthy(),{timeout:7000});
    expect(facts().supervisor!.receipts).toContainEqual(expect.objectContaining({actor:'pm',kind:'hold',nodeIds:['next']}));
    expect((await post(url+'/messages',{text:'重新查看已授权的包装安排。'})).statusCode).toBe(200);
    await vi.waitFor(()=>expect(facts().supervisor!.receipts).toContainEqual(expect.objectContaining({actor:'pm',kind:'release',nodeIds:['next']})),{timeout:7000});
    const pmCalls=calls.filter(req=>req.nodeId.startsWith('attempt-')||req.nodeId==='supervisor:read-only');
    expect(pmCalls.length).toBeGreaterThanOrEqual(3);
    for(const req of pmCalls){
      expect(req).toMatchObject({agentId:agent,model:pmModel,policy:'default',supervisorControl:true});
      expect(req.sessionId).toBeUndefined(); expect(req.instructionAttemptId).toBeUndefined();
      if(agent!=='opencode') {
        const project = await realpath(root);
        if(req.nodeId.startsWith('attempt-')) expect(req.cwd.startsWith(join(project,'work',id,'plan-'))).toBe(true);
        else expect(req.cwd).toBe(project);
      }
      expect(req.prompt).not.toContain('PRIVATE_WORKER_STDOUT');
    }
    expect(calls.find(req=>req.nodeId.startsWith('check-'))).toMatchObject({agentId:'codex',model:'reviewer',supervisorControl:true});
    expect(calls.find(req=>req.nodeId==='first')).toMatchObject({agentId:'codex',model:'worker'});
    expect(facts().completedAt).toBeUndefined();
  }finally{await ctx?.app.close();vi.unstubAllEnvs();await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:80});}
},25000);
