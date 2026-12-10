import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DEFAULT_AGENT_PROFILES, type AgentRunner } from '@orchestrator/core';
import { expect, it, vi } from 'vitest';
import { interviewSkill } from '../src/interview-skill.js';
import { SpecInterviews } from '../src/spec-interviews.js';

it.each([false,true])('persists a real prompt dispatch, distinct from native skill event: %s',async nativeEvent=>{
  const base=resolve(tmpdir()),root=await mkdtemp(join(base,'workflow-skill-fixture-'));
  try {
    await writeFile(join(root,'SKILL.md'),'UNTRUSTED_WORKSPACE_INSTRUCTION');
    let dispatched='';
    const runner: AgentRunner={run:async(req,chunk)=>{
      dispatched=req.prompt ?? '';
      if(nativeEvent) chunk(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Skill',input:{secret:'DO_NOT_PERSIST'}}]}})+'\n');
      const result=JSON.stringify({status:'question',questions:[{title:'a',question:'b',recommendation:'c'}]});
      chunk(JSON.stringify({type:'result',result})+'\n');
      return {ok:true,exitCode:0,output:result};
    }};
    const profile={...DEFAULT_AGENT_PROFILES.find(a=>a.id==='workbuddy')!,availability:'ready' as const,enabled:true};
    const svc=new SpecInterviews(runner,()=>({prepare:async()=>root,release:async()=>{}}),()=>profile,()=>{},root);
    const s=await svc.start(root,'fixture','workbuddy');
    await vi.waitFor(()=>expect(svc.activity[0]?.status).toBe('completed'));
    const persisted=await svc.read(root,s.id);
    expect(dispatched).toContain(interviewSkill.instructions);
    expect(dispatched).not.toContain('UNTRUSTED_WORKSPACE_INSTRUCTION');
    expect(persisted?.lastSkillReceipt).toMatchObject({mode:'bundled-instructions',id:'requirements-interview',
       sha256:createHash('sha256').update(interviewSkill.instructions).digest('hex'),dispatchCount:1,nativeSkillToolEvents:nativeEvent?1:0});
    expect(JSON.stringify(persisted)).not.toContain('DO_NOT_PERSIST');
    expect(svc.activity[0]?.description).toContain('不代表 CLI 调用了原生 Skill');
  } finally {if(dirname(resolve(root))===base && root.startsWith(join(base,'workflow-skill-fixture-')))await rm(root,{recursive:true,force:true});}
});
