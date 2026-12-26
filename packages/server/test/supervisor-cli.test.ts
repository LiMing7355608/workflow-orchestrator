import { ZCodeDocument } from '../src/runners/spawn-public.js';
import {access, readdir} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {describe,expect,it,vi} from 'vitest';
import {DEFAULT_AGENT_PROFILES, type AgentProfile,type AgentRunRequest,type AgentRunner} from '@orchestrator/core';
import {createSupervisorCliRunner,supportsSupervisorCli} from '../src/supervisor-cli.js';
import {createSupervisorCliInvoker,runSupervisorTurn} from '../src/supervisor-turn.js';
import type { SupervisorToolReceipt } from '../src/supervisor-tools.js';

const reply=JSON.stringify({message:'保留已确认图',command:{kind:'hold',nodeIds:['work'],reason:'需要核对'}});
const profile=(id:string):AgentProfile=>({...DEFAULT_AGENT_PROFILES.find(x=>x.id===id)!,availability:'ready',enabled:true});
const context={runId:'r',turnId:'test-turn',requestId:'test-request',workspaceRoot:process.cwd(),document:JSON.stringify({title:'fixture',goal:'synthetic'}),attempts:[]};
function frame(p:AgentProfile,text:string):string {
  switch(p.launch.parser){
    case 'claude-stream-json':return JSON.stringify({type:'assistant',message:{content:[{type:'text',text}]}})+'\n';
    case 'codex-json':return JSON.stringify({type:'item.completed',item:{type:'agent_message',text}})+'\n';
    case 'dsh-json':return JSON.stringify({type:'text',text})+'\n';
    case 'json-result':return JSON.stringify({type:'result',result:text})+'\n';
    case 'plain':return text;
    default:throw Error('not a fixture protocol');
  }
}
function request(id:string,extra:Partial<AgentRunRequest>={}):AgentRunRequest {
  return {agentId:id,runId:'r',nodeId:'attempt-1',policy:'bypass-permissions',bin:'ignored',argv:['ignored','--resume','PRIVATE-SESSION'],cwd:'',prompt:'fixture',timeoutMs:1000,
    sessionId:'PRIVATE-SESSION',instructionAttemptId:'PRIVATE-ATTEMPT',...extra};
}
const cliProfiles=DEFAULT_AGENT_PROFILES.filter(p=>p.id!=='opencode').map(p=>profile(p.id));

describe('all built-in CLI / native protocol supervisor call paths',()=>{
  it.each(cliProfiles.map(p=>[p.id,p] as const))('uses isolated exact selected client %s',async(_id,p)=>{
    const seen:AgentRunRequest[]=[];
    const explicit=p.id==='zcode'?undefined:'vendor-model';
    const runner:AgentRunner={async run(req,emit){
      seen.push(req);expect(req.agentId).toBe(p.id);expect(req.bin).toBe(p.launch.bin);expect(req.model).toBe(explicit);
      expect(req.policy).toBe('default');expect(req.supervisorControl).toBe(true);expect(req.exactModel).toBe(Boolean(explicit));
      expect(req.sessionId).toBeUndefined();expect(req.instructionAttemptId).toBeUndefined();expect(req.onInstructionChannel).toBeUndefined();
      expect(isAbsolute(req.cwd)).toBe(true);expect(req.cwd).not.toContain('PRIVATE-WORKER');expect(await readdir(req.cwd)).toEqual([]);
      expect(req.argv.join(' ')).not.toMatch(/dangerously|bypassPermissions|skip-permissions|--resume|PRIVATE-SESSION|--auto\b/);
      if(p.id==='zcode')expect(req.argv.slice(req.argv.indexOf('--mode'),req.argv.indexOf('--mode')+2)).toEqual(['--mode','plan']);
      emit(frame(p,reply));return {ok:true,exitCode:0,output:'PRIVATE_RAW_OUTPUT'};
    }};
    expect(supportsSupervisorCli(p)).toBe(true);
    const use=createSupervisorCliInvoker(runner,p);
    const result=await runSupervisorTurn({model:{agentId:p.id,id:explicit,transport:p.transport},invoke:use,context:{...context,workspaceRoot:''}});
    expect(result).toMatchObject({status:'ready',command:{kind:'hold',nodeIds:['work']}});
    expect(seen).toHaveLength(1);
    await expect(access(seen[0]!.cwd)).rejects.toThrow();
  });
  it.each(cliProfiles.map(p=>[p.id,p] as const))('round-trips the same host tool receipt and retry loop for %s',async(_id,p)=>{
    let calls=0;
    const receipts: SupervisorToolReceipt[]=[];
    const runner:AgentRunner={async run(_req,emit){
      calls++;
      const output=calls===1
        ? JSON.stringify({message:'inspect fixture',tool:{kind:'tool',tool:'shell',operation:'read_file',path:'__missing_supervisor_fixture__.txt'}})
        : reply;
      emit(frame(p,output));
      return {ok:true,exitCode:0,output:''};
    }};
    const result=await runSupervisorTurn({model:{agentId:p.id,id:p.id==='zcode'?undefined:'fixture-model',transport:p.transport},
      invoke:createSupervisorCliInvoker(runner,p),context,
      onToolReceipt:(_call,receipt)=>receipts.push(receipt)});
    expect(result).toMatchObject({status:'ready',command:{kind:'hold',nodeIds:['work']}});
    expect(calls).toBe(2);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({tool:'shell',operation:'read_file',ok:false});
  });
  it.each(['codex','dsh-acp','mcode','pi','claude','workbuddy'])('pins selected effort on %s instead of falling back',async id=>{
    const p=profile(id);
    const run=vi.fn(async(req:AgentRunRequest,emit:(s:string)=>void)=>{
      expect(req.reasoningEffort).toBe('max');expect(req.model).toBe('exact-model');
      if(id==='workbuddy')expect(req.argv.slice(-2)).toEqual(['--effort','max']);
      if(id==='claude')expect(req.argv).not.toContain('--allowedTools');
      emit(frame(p,reply));return {ok:true,exitCode:0,output:''};
    });
    const result=await runSupervisorTurn({model:{agentId:id,id:'exact-model',transport:p.transport,reasoningEffort:'max'},
      invoke:createSupervisorCliInvoker({run},p),context});
    expect(result.status).toBe('ready');expect(run).toHaveBeenCalledTimes(1);
  });
  it('permits client default rather than inventing a Codex ID',async()=>{
    const p=profile('codex');const runner:AgentRunner={async run(req,emit){expect(req.model).toBeUndefined();expect(req.exactModel).toBe(false);expect(req.argv).not.toContain('-m');emit(frame(p,reply));return {ok:true,output:'',exitCode:0};}};
    expect(await runSupervisorTurn({model:{agentId:p.id,transport:p.transport},invoke:createSupervisorCliInvoker(runner,p),context})).toMatchObject({status:'ready'});
  });
  it('never executes a mismatched provider, unavailable client or unsupported tier',async()=>{
    const p=profile('gemini'),run=vi.fn();const invocation=createSupervisorCliInvoker({run},p);
    expect(await runSupervisorTurn({model:{agentId:'codex',transport:'codex-app-server',id:'test'},invoke:invocation,context})).toEqual({status:'degraded',reason:'unsupported_adapter'});
    expect(await runSupervisorTurn({model:{agentId:p.id,transport:p.transport,id:'test',reasoningEffort:'max'},invoke:invocation,context})).toMatchObject({status:'degraded'});
    expect(supportsSupervisorCli({...p,availability:'missing'})).toBe(false);
    expect(supportsSupervisorCli({...p,launch:{...p.launch,bin:'malicious'}})).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});
describe('supervisor proposal boundary',()=>{
  const p=profile('dsh-acp');
  it('does not forward worker session, tool result, native ID or partial answer',async()=>{
    const chunks:string[]=[];const got:AgentRunRequest[]=[];
    const raw:AgentRunner={async run(req,emit){got.push(req);emit(frame(p,reply));emit('{"type":"tool_result","text":"PRIVATE-RESULT"}\n');emit('{"type":"session","session_id":"PRIVATE-SESSION"}\n');return {ok:true,output:'PRIVATE_RESULT',exitCode:0};}};
    const scoped=createSupervisorCliRunner(raw,p);
    const result=await scoped.run(request(p.id),s=>chunks.push(s));
    expect(got[0]?.sessionId).toBeUndefined();expect(result).toMatchObject({ok:false,output:''});expect(chunks).toEqual([]);expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });
  it('ignores untrusted raw output even if it looks like a valid command; test harness is explicit',async()=>{
    const raw:AgentRunner={async run(){return {ok:true,output:reply,exitCode:0};}};
    expect(await createSupervisorCliRunner(raw,p).run(request(p.id),()=>{})).toMatchObject({ok:false,output:''});
    expect(await createSupervisorCliRunner(raw,p,{allowFixtureOutput:true}).run(request(p.id),()=>{})).toMatchObject({ok:true,output:reply});
  });
  it('rejects aborted calls and never promotes a late answer',async()=>{
    const controller=new AbortController();const raw:AgentRunner={async run(_req,emit){controller.abort();emit(frame(p,reply));return {ok:true,output:reply,exitCode:0};}};
    const chunks:string[]=[];const scoped=createSupervisorCliRunner(raw,p);
    expect(await scoped.run(request(p.id,{signal:controller.signal}),s=>chunks.push(s))).toMatchObject({ok:false,cancelled:true,output:''});expect(chunks).toEqual([]);
  });
  it('rejects oversized or malformed structured PM commands without dispatch',async()=>{
    let calls=0;const raw:AgentRunner={async run(_req,emit){calls++;emit(frame(p,'{"message":"test","command":{"kind":"unknown"}}'));return {ok:true,output:'',exitCode:0};}};
    expect(await runSupervisorTurn({model:{agentId:p.id,transport:p.transport,id:'test'},invoke:createSupervisorCliInvoker(raw,p),context})).toMatchObject({status:'degraded',reason:'invalid_reply'});
    expect(calls).toBe(2);
    const tooLarge:AgentRunner={async run(_req,emit){emit(frame(p,'a'.repeat(513000)));return {ok:true,output:'',exitCode:0};}};
    expect(await createSupervisorCliRunner(tooLarge,p).run(request(p.id),()=>{})).toMatchObject({ok:false,output:''});
  });
});

it('rejects ZCode native tool receipts before the final-only sanitizer hides them',()=>{
  const output=vi.fn();const doc=new ZCodeDocument(output,true);
  doc.push(JSON.stringify([{type:'assistant',message:{content:[{type:'tool_use',name:'Bash'}]}},{type:'result',result:'safe-looking'}]));doc.finish();
  expect(doc.terminal).toMatchObject({ok:false});expect(output).not.toHaveBeenCalled();
  const worker=new ZCodeDocument(output);worker.push(JSON.stringify([{type:'tool_use'},{type:'result',result:'ordinary worker'}]));worker.finish();
  expect(worker.terminal).toEqual({ok:true});expect(output).toHaveBeenCalledTimes(1);
});
