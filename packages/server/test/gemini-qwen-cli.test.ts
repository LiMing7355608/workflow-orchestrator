import { expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { HeadlessPublicStream, type HeadlessPlatform } from '../src/runners/headless-public.js';
import { buildAgentArgv, DEFAULT_AGENT_PROFILES } from '../../core/src/agents.js';
import { SpawnAgentRunner } from '../src/runners.js';
vi.mock('../src/probe.js',()=>({ resolveExecutable:()=>({command:process.execPath,prefixArgs:[],path:process.execPath}) }));

const samples = {
  gemini:[{type:'init',session_id:'abc'},{type:'message',role:'user',content:'HIDDEN_USER'},{type:'message',role:'assistant',content:'Hello',delta:true},
    {type:'tool_use',tool_name:'read_file',parameters:{path:'HIDDEN_PATH'}},{type:'tool_result',status:'success',output:'HIDDEN_TOOL'},
    {type:'message',role:'assistant',content:'Done'},{type:'result',status:'success',stats:{total_tokens:12}}],
  qwen:[{type:'system',subtype:'session_start',session_id:'abc'}, {type:'assistant',message:{content:[{type:'thinking',thinking:'HIDDEN_REASONING'},
    {type:'tool_use',name:'read_file',input:{path:'HIDDEN_PATH'}},{type:'text',text:'Hello'}]}},{type:'user',message:{content:[{type:'tool_result',content:'HIDDEN_TOOL'}]}},
    {type:'result',is_error:false,subtype:'success',result:'Done',usage:{total_tokens:12}}],
};
for(const platform of ['gemini','qwen'] as const){
  it(platform+' filters fragmented JSON and only emits public text, tool identifiers and terminal status',()=>{
    let out='';const stream=new HeadlessPublicStream(platform,s=>{out+=s});
    const lines=samples[platform].map(s=>JSON.stringify(s)).join('\r\n');
    for(let i=0;i<lines.length;i+=5)stream.push(lines.slice(i,i+5));stream.finish();
    expect(stream.terminal).toEqual({ok:true});expect(out).toContain('Hello');expect(out).toContain('Done');
    expect(out).toContain('read_file');expect(out).not.toContain('HIDDEN');expect(out).toContain('"total_tokens":12');
  });
  it(platform+' missing or unsuccessful terminal is not treated as success; stderr never leaks',async()=>{
    const proc=new SpawnAgentRunner();
    const script='process.stderr.write("HIDDEN_STDERR");console.log('+JSON.stringify(JSON.stringify({type:'result',subtype:'error',status:'error',result:'HIDDEN_RESULT'}))+')';
    const run=await proc.run({runId:'offline',nodeId:'node',agentId:platform,bin:platform,cwd:tmpdir(),timeoutMs:5000,policy:'default',
      argv:[platform,'-e',script,'--','stream-json']},()=>{});
    expect(run.ok).toBe(false);expect(JSON.stringify(run)).not.toContain('HIDDEN');
  });
}
it('headless and ACP presets avoid broad approval, keep task off argv and bound untrusted model names',()=>{
  for(const id of ['gemini','qwen','kimi-acp','copilot-acp']){
    const profile=DEFAULT_AGENT_PROFILES.find(p=>p.id===id)!;
    const argv=buildAgentArgv(profile,{prompt:'PRIVATE_TASK',model:'ABC-2',policy:'bypass-permissions'});
    expect(profile.enabled).toBe(false);expect(profile.availability).not.toBe('ready');
    expect(argv.join(' ')).not.toMatch(/PRIVATE_TASK|allow-all|auto-edit|auto_edit|--afk|--print|yolo/);
    if(id==='kimi-acp')expect(argv).toEqual(['kimi','acp']);
    else if(id==='copilot-acp')expect(argv).toEqual(['copilot','--acp','--stdio']);
    else {expect(argv).toContain('stream-json');expect(argv).toContain('ABC-2');expect(()=>buildAgentArgv(profile,{model:'bad & x'})).toThrow();}
  }
});
it('a Windows Copilot launcher without a CLI version is not an installed ACP server',async()=>{
  const {mergeProbe}=await vi.importActual<typeof import('../src/probe.js')>('../src/probe.js');
  const p=DEFAULT_AGENT_PROFILES.find(p=>p.id==='copilot-acp')!;
  expect(mergeProbe(p,{installed:true}).availability).toBe('missing');
  expect(mergeProbe(p,{installed:true,version:'1.2.3'}).availability).toBe('installed');
});
it('a local offline subprocess can complete a valid turn but not an unterminated one',async()=>{
  for(const id of ['gemini','qwen'] as const){
    for(const complete of [true,false]){
      const records=complete?samples[id]:samples[id].slice(0,-1);
      const code='console.log('+JSON.stringify(records.map(e=>JSON.stringify(e)).join('\n'))+')';
      const result=await new SpawnAgentRunner().run({runId:'offline',nodeId:id,agentId:id,bin:id,cwd:tmpdir(),timeoutMs:5000,
        policy:'default',argv:[id,'-e',code,'--','stream-json']},()=>{});
      expect(result.ok).toBe(complete);expect(result.output).not.toContain('HIDDEN');
    }
  }
});
it('Gemini subprocess reports one aggregate, not one charge per model or duplicate terminal', async () => {
  const report = vi.fn();
  const stats = { input_tokens: 15, output_tokens: 4, cached: 6, total_tokens: 22,
    models: { 'gemini-fixture-a': {total_tokens: 12}, 'gemini-fixture-b': {total_tokens: 10} } };
  const terminal = { type: 'result', status: 'success', stats };
  const code = 'console.log('+JSON.stringify([samples.gemini[0], samples.gemini[2], terminal, terminal]
    .map(e => JSON.stringify(e)).join('\n'))+')';
  const result = await new SpawnAgentRunner().run({ runId:'offline',nodeId:'role-product-usage',agentId:'gemini',
    bin:'gemini',cwd:tmpdir(),timeoutMs:5000,policy:'default',onUsage:report,
    argv:['gemini','-e',code,'--','stream-json'] },()=>{});
  expect(result.ok).toBe(true);
  expect(report.mock.calls).toEqual([[{ key:'turn',source:'gemini',
    tokens:{input:15,output:4,cacheRead:6,total:22},model:undefined }]]);
});
it('Gemini keeps missing totals unknown and a reported zero intact', () => {
  const report=vi.fn();
  const stream=new HeadlessPublicStream('gemini',()=>{},report);
  stream.push(JSON.stringify({type:'result',status:'error',stats:{input_tokens:0,output_tokens:-1,
    models:{'gemini-fixture':{input_tokens:0}}}})+'\n');
  expect(stream.terminal?.ok).toBe(false);
  expect(report).toHaveBeenCalledExactlyOnceWith({key:'turn',source:'gemini',model:'gemini-fixture',tokens:{input:0}});
});
it('does not silently pass malformed/incomplete terminal streams',()=>{
  for(const p of ['gemini','qwen'] as HeadlessPlatform[]){
    const s=new HeadlessPublicStream(p,()=>{});s.push('not-json\n');s.finish();expect(s.terminal).toBeUndefined();
  }
});

it('Gemini notices and startup do not refresh visible progress, but text and tool lifecycle do', () => {
  const events: Array<[string, boolean]> = [];
  const stream = new HeadlessPublicStream('gemini', (line, progress) => {events.push([line, progress]);});
  for (const row of [{type:'init'}, {type:'error',message:'PRIVATE_NOTICE'}, {type:'tool_result',status:'success'},
    {type:'message',role:'assistant',content:'public text'}]) stream.push(JSON.stringify(row) + '\n');
  expect(events.map(([line, progress]) => [JSON.parse(line).phase ?? JSON.parse(line).type, progress])).toEqual([
    ['turn_start',false], ['provider_notice',false], ['tool_finished',true], ['assistant',true],
  ]);
  expect(JSON.stringify(events)).not.toContain('PRIVATE_NOTICE');
});
