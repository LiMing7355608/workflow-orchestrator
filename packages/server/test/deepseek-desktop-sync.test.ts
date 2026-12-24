import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { DEFAULT_AGENT_PROFILES } from '@orchestrator/core';
import { buildApp } from '../src/app.js';
import type { AgentRunner } from '@orchestrator/core';
import { AcpRunner } from '../src/runners/acp.js';
import { resolveExecutable } from '../src/probe.js';

vi.mock('../src/probe.js', async load => ({
  ...await load<typeof import('../src/probe.js')>(), resolveExecutable: vi.fn(),
}));

// An installed local ACP peer, never a model account. The desktop's exact
// directory and chargeable-check endpoints use the same wire protocol as DSH.
it('syncs the DeepSeek directory and depths in its actual cwd, then verifies only a separate real reply', async () => {
  const data = await mkdtemp(join(tmpdir(), 'deepseek-sync-'));
  const peer = join(data, 'peer.cjs');
  await writeFile(peer, `
    const send = body => console.log(JSON.stringify({jsonrpc:'2.0', ...body}));
    const idOf = JSON.stringify(['local','jade']), other = JSON.stringify(['alternate','jade']), refused = JSON.stringify(['refused','jade']);
    let active = idOf;
    const options = () => [{id:'model',name:'Model',category:'model',type:'select',currentValue:active,options:[idOf,other,refused].map(value=>({value,name:'Jade'}))},
      {id:'reasoning_effort',name:'Effort',category:'thought_level',type:'select',currentValue:active===idOf?'high':'low',options:[{value:active===idOf?'high':'low',name:'Effort'}]}];
    if (process.argv.slice(2).join(' ') !== '--profile acp') process.exit(12);
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line);
      if (method==='initialize') return send({id,result:{protocolVersion:params.protocolVersion,agentCapabilities:{}}});
      if (method==='session/new') {
        if (params.cwd !== process.cwd()) return send({id,error:{code:-32602,message:'wrong workspace'}});
        return send({id,result:{sessionId:'local-test',configOptions:options()}});
      }
      if (method==='session/set_config_option' && params.configId==='model') {
        if (params.value === other) active = other;
        return send({id,result:{configOptions:options()}});
      }
      if (method==='session/prompt') {
        if (!params.prompt.some(p=>p.type==='text' && p.text.includes('WORKFLOW_OK'))) return send({id,error:{code:-32602,message:'unexpected prompt'}});
        for (const text of ['WORK','FLOW_OK']) send({method:'session/update',params:{sessionId:'local-test',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
        return send({id,result:{stopReason:'end_turn'}});
      }
      return send({id,error:{code:-32601,message:'unexpected method'}});
    });
  `);
  const real = DEFAULT_AGENT_PROFILES.find(p => p.id === 'dsh-acp')!;
  // Use node for installation/version checks so the fixture works on Linux too.
  const profile = { ...real, launch: { ...real.launch, bin: 'node' } };
  vi.mocked(resolveExecutable).mockResolvedValue({ command: process.execPath, prefixArgs:[peer], path:process.execPath });
  vi.stubEnv('AGENT_RUNNER','real');
  const acp = new AcpRunner();
  const invoke = vi.fn<AgentRunner['run']>(acp.run.bind(acp));
  const ctx = await buildApp({logger:false, logPath:join(data,'events.jsonl'), catalog:[profile], runner:{run:invoke}});
  const api = ctx.app;
  try {
    const base = '/api/agents/dsh-acp';
    for (const root of ['relative', join(data,'missing')]) {
      const denied = await api.inject({url:base+'/models', query:{refresh:'true',workspaceRoot:root}});
      expect(denied.statusCode).toBe(409);
      expect(resolveExecutable).not.toHaveBeenCalled();
    }
    const root = await realpath(data);
    const sync = await api.inject({url:base+'/models', query:{refresh:'true',workspaceRoot:root}});
    expect(sync.statusCode, sync.body).toBe(200);
    expect(sync.json()).toMatchObject({defaultModel:'["local","jade"]',selectedModel:'["local","jade"]',
      models:[{id:'["local","jade"]',reasoning:{levels:[{id:'high'}]}},{id:'["alternate","jade"]'},{id:'["refused","jade"]'}]});
    const select = (model:string) => api.inject({url:base+'/models',query:{refresh:'true',workspaceRoot:root,model}});
    const ambiguous = await select('Jade');
    expect(ambiguous.statusCode).toBe(200); // directory still visible to reselect
    expect(ambiguous.json().selectedModel).toBeUndefined();
    expect(ambiguous.json().message).toContain('完全匹配');
    const picked = await select('["alternate","jade"]');
    expect(picked.statusCode,picked.body).toBe(200);
    expect(picked.json()).toMatchObject({selectedModel:'["alternate","jade"]'});
    expect(picked.json().models[1].reasoning.levels[0].id).toBe('low');
    const rejected = await select('["refused","jade"]');
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json().message).toContain('未确认');
    expect(rejected.json().models).toBeUndefined();
    expect(invoke).not.toHaveBeenCalled();
    expect((await api.inject('/api/agents?scope=local')).json()[0].verifiedAt).toBeUndefined();
    const check = await api.inject({method:'POST',url:base+'/check?scope=local'});
    expect(check.statusCode,check.body).toBe(200);
    expect(check.json()[0]).toMatchObject({availability:'ready', verifiedAt:expect.any(String)});
    expect(invoke).toHaveBeenCalledTimes(1);
  } finally {
    await api.close();
    vi.unstubAllEnvs(); vi.clearAllMocks();
    await rm(data,{recursive:true,force:true});
  }
}, 30_000);
