import { mkdtemp, readFile, rm, symlink, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { DEFAULT_AGENT_PROFILES, type AgentRunRequest, type RunFacts } from '@orchestrator/core';
import { AgentActivity } from '../src/agent-activity.js';
import { resolveExecutable } from '../src/probe.js';
import { AcpRunner } from '../src/runners/acp.js';
import { listCliModels, parseVerboseOpenCodeCatalog, parseOpenCodeCatalog } from '../src/cli-models.js';

vi.mock('../src/probe.js', () => ({ resolveExecutable: vi.fn() }));
const id = '["opencode-go","deepseek-v4.1-flash"]';
const other = '["another-provider","deepseek-v4.1-flash"]';
const session = 'existing-session';

// An isolated JSON-RPC peer, not a paid provider. A prompt before both confirmations
// or an attempt to open a replacement session can never pass the fixture.
const peer = (scenario: string) => [
  "const scenario="+JSON.stringify(scenario)+", target="+JSON.stringify(id)+", other="+JSON.stringify(other)+";",
  "const send = msg => console.log(JSON.stringify({ jsonrpc:'2.0', ...msg }));",
  "let chosen=other, level='low';",
  "const select=(id,category,current,values)=>({ id,category,currentValue:current,type:'select',name:id,options:values.map(value=>({value,name:value})) });",
  "const models=()=>select('model','model',chosen,[other,target]); const effort=()=>select('reasoning_effort','thought_level',level,['low','high']);",
  "const report=(sid,update)=>send({ method:'session/update',params:{sessionId:sid,update} });",
  "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const {id,method,params}=JSON.parse(line);",
  "const result=data=>send({id,result:data}), reject=()=>send({id,error:{code:-32602,message:'not available'}});",
  "if(method==='initialize') return result({protocolVersion:1,agentCapabilities:scenario==='load'?{loadSession:true}:{sessionCapabilities:{resume:{}}}});",
  "if(params?.sessionId!=='existing-session') return reject();",
  "if(method==='session/resume'||method==='session/load'){if(scenario==='lost') return reject();",
  "if(scenario==='load'){report(params.sessionId,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'old transcript'}});",
  "report(params.sessionId,{sessionUpdate:'config_option_update',configOptions:[models(),effort()]});}",
  "if(scenario==='sparse')return result({configOptions:[models()]}); return result({});}",
  "if(method==='session/set_config_option'){if(params.configId==='model'){if(params.value!==target||scenario==='denied')return reject();chosen=target;",
  "return result({configOptions:scenario==='sparse'||scenario==='missing-level'?[models()]:[models(),effort()]});}",
  "if(params.configId==='reasoning_effort'){ if(scenario==='missing-level'||params.value!=='high')return reject();level=params.value;",
  "if(scenario==='model-drift')chosen=other; return result({configOptions:[models(),effort()]});}return reject();}",
  "if(method==='session/prompt'){if(chosen!==target||level!=='high')return reject();report(params.sessionId,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'verified output'}});return result({stopReason:'end_turn'});}return reject();});",
].join('\n');

it.each(['restored','load','sparse','denied','lost','missing-level','model-drift'])('resumes frozen worker with same-session model+effort evidence: %s', async scenario => {
  const profile = {...DEFAULT_AGENT_PROFILES.find(a=>a.id==='dsh-acp')!, enabled:true,availability:'ready' as const};
  vi.mocked(resolveExecutable).mockResolvedValue({ command:process.execPath,path:process.execPath,prefixArgs:['-e',peer(scenario),'--'] });
  const grant = { agentId:profile.id,model:id,reasoning:'high' };
  const node = {id:'T3',agentId:profile.id,type:'implement' as const,title:'worker',description:'',files:[],dependsOn:[],modelSlot:'I1',attempts:1,maxAttempts:2};
  const run: RunFacts = {id:'trial',title:'trial',workspaceRoot:tmpdir(),createdAt:new Date().toISOString(),specVersion:'v1.0',stage:'execute',goal:'app',summary:'',
    nodes:{T3:node},nodeOrder:['T3'],modelGrants:{implement:[grant],review:[grant]}};
  const directory=vi.fn(async()=>undefined);
  const observed=new AgentActivity(()=>run,()=>{}).observe(new AcpRunner(),()=>profile,directory,true);
  const request: AgentRunRequest={runId:'trial',nodeId:'T3',agentId:profile.id,model:id,sessionId:session,bin:'dsh',argv:['dsh','acp'],
    cwd:tmpdir(),timeoutMs:5000,policy:'default',stdin:'task'};
  const result=await observed.run(request,()=>{});
  expect(directory).not.toHaveBeenCalled(); // A different catalog process cannot attest this session.
  if(['restored','load','sparse'].includes(scenario)){ expect(result.ok,result.error).toBe(true);expect(result.output).toBe('verified output'); }
  else { expect(result.ok).toBe(false);expect(result.output).toBe('');expect(result.error).toMatch(/确认|原会话/); }
},12000);

it('reads real OpenCode v1 verbose and v2 variants without borrowing another provider or a creative preset',()=>{
  const variants={low:{openai:{reasoningEffort:'low'}},high:{thinking:{budgetTokens:800}},max:{disabled:true,reasoningEffort:'max'},art:{temperature:0.8}};
  const raw={id:'sample',providerID:'first',variants};
  const v1=parseVerboseOpenCodeCatalog(['first/sample',JSON.stringify(raw,null,2),'second/sample',JSON.stringify(raw,null,2)].join('\r\n'));
  expect(v1.map(m=>m.id)).toEqual(['first/sample']);expect(v1[0]?.reasoning?.levels.map(l=>l.id)).toEqual(['low','high']);
  const v2=parseOpenCodeCatalog(JSON.stringify({data:[{...raw,variants:[{id:'low',settings:variants.low},{id:'art',settings:variants.art},
    {id:'max',disabled:true,settings:variants.max}]}]}));
  expect(v2[0]?.reasoning?.levels.map(l=>l.id)).toEqual(['low']);
});

it('queries the v2 service for the actual working directory; an empty first response is not a missing tier',async()=>{
  const parent=await mkdtemp(join(tmpdir(),'opencode-scope-'));
  const cwd=join(parent,'alias');
  const count=join(cwd,'calls');
  const model='opencode/deepseek-v4.1-flash-free';
  try{
    await mkdir(join(parent,'workspace'));
    await symlink(join(parent,'workspace'),cwd,process.platform==='win32'?'junction':'dir');
    const program=[
      "const fs=require('fs'),p="+JSON.stringify(count)+";",
      "const header='x-opencode-directory:'+encodeURIComponent(process.cwd());",
      "if(JSON.stringify(process.argv.slice(1))!==JSON.stringify(['api','model.list','--header',header]))process.exit(3);",
      "const n=fs.existsSync(p)?2:1;fs.writeFileSync(p,String(n));",
      "console.log(JSON.stringify({location:{directory:process.cwd()},data:n===1?[]:[{id:'deepseek-v4.1-flash-free',providerID:'opencode',enabled:true,variants:[{id:'low',settings:{reasoningEffort:'low'}}]}]}));"
    ].join('\n');
    vi.mocked(resolveExecutable).mockResolvedValue({command:process.execPath,path:process.execPath,prefixArgs:['-e',program,'--']});
    const profile={...DEFAULT_AGENT_PROFILES.find(a=>a.id==='opencode')!,version:'2.4.5'};
    const directory=await listCliModels(profile,cwd,model);
    expect(await readFile(count,'utf8')).toBe('2');
    expect(directory.models).toMatchObject([{id:model,reasoning:{levels:[{id:'low'}]}}]);
    for(const location of [{directory:join(cwd,'other')},{}])
      expect(()=>parseOpenCodeCatalog(JSON.stringify({data:[],location}),cwd)).toThrow(/当前工作区/);
  }finally{ await rm(parent,{recursive:true,force:true}); }
});
