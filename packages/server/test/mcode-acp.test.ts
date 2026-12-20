import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { buildAgentArgv, DEFAULT_AGENT_PROFILES } from '../../core/src/agents.js';
import { resolveExecutable } from '../src/probe.js';
import { AcpRunner, listAcpModels } from '../src/runners/acp.js';
import { mcodeSessionModels } from '../src/runners/mcode-models.js';

vi.mock('../src/probe.js', () => ({ resolveExecutable: vi.fn() }));
const profile = DEFAULT_AGENT_PROFILES.find(agent => agent.id === 'mcode')!;
const current = 'local/basic';
const target = 'local/worker#thinking';
const models = (id: string) => ({ currentModelId: id, availableModels: [current, target].map(modelId => ({ modelId, name: 'Worker' })) });
const levels = (id: string) => ({ id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: id, options: [{ value: id, name: id }] });

// A stdio peer, never a provider account. Outputs are only possible if the
// prompt arrived AFTER the exact requested model was selected in this session.
function peer(mode: 'legacy' | 'modern' | 'mismatch' | 'empty-result' | 'resume' | 'resume-rejected' | 'effort-change' | 'effort-loses-model' | 'delayed-success' | 'delayed-failure') {
  const script = `
    const send = body => console.log(JSON.stringify({jsonrpc:'2.0', ...body}));
    if (JSON.stringify(process.argv.slice(1)) !== '["acp"]') process.exit(1);
    let picked = ${JSON.stringify(current)};
    const target = ${JSON.stringify(target)}, mode = ${JSON.stringify(mode)};
    let effort = 'low';
    const roster = ${JSON.stringify(models(current))};
    const options = () => [
      ...(mode === 'modern' ? [{id:'model',name:'Model',category:'model',type:'select',currentValue:picked,
        options:roster.availableModels.map(x => ({value:x.modelId,name:x.name}))}] : []),
      picked === target ? ((mode.startsWith('effort-')) ?
        {id:'effort',name:'Effort',category:'thought_level',type:'select',currentValue:effort,
          options:['low','high'].map(value => ({value,name:value}))} : ${JSON.stringify(levels('low'))}) : ${JSON.stringify(levels('high'))}
    ];
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line);
      if (method === 'initialize') return send({id, result:{protocolVersion:params.protocolVersion,agentCapabilities:mode.startsWith('resume') ? {sessionCapabilities:{resume:{}}} : {}}});
      if (method === 'session/resume' && mode === 'resume' && params.sessionId === 'fixture') return send({id,result:{models:roster,configOptions:options()}});
      if (method === 'session/new' && mode !== 'resume') return send({id, result:{sessionId:'fixture',models:roster,configOptions:options()}});
      if ((method === 'session/set_model' && mode !== 'modern' && params.modelId === target)
       || (method === 'session/set_config_option' && mode === 'modern' && params.configId === 'model' && params.value === target)) {
        if (params.sessionId !== 'fixture') return send({id,error:{code:-32602,message:'wrong session'}});
        if (mode === 'empty-result') return send({id,result:{}});
        if (mode !== 'mismatch') picked = target;
        return send({id,result:{models:{...roster,currentModelId:picked},configOptions:options()}});
      }
      if (method === 'session/set_config_option' && params.configId === 'effort' && params.value === 'high' && mode.startsWith('effort-')) {
        effort = params.value;
        return send({id,result:{...(mode === 'effort-change' ? {models:{...roster,currentModelId:picked}} : {}),configOptions:options()}});
      }
      if (method === 'session/prompt' && picked === target) {
        send({method:'session/update',params:{sessionId:'fixture',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'fixture result'}}}});
        if (mode.startsWith('delayed-')) return setTimeout(() => send({id,result:{
          stopReason: mode === 'delayed-success' ? 'end_turn' : 'max_tokens'
        }}),1000);
        return send({id,result:{stopReason:'end_turn'}});
      }
      return send({id,error:{code:-32602,message:'unexpected operation'}});
    });
  `;
  vi.mocked(resolveExecutable).mockResolvedValue({ command: process.execPath, prefixArgs: ['-e', script, '--'], path: process.execPath });
}
function run(model: string | undefined, reasoningEffort?: string, sessionId?: string) {
  return new AcpRunner().run({
    runId: 'mcode-test', nodeId: 'node', agentId: profile.id, bin: 'mcode', cwd: tmpdir(),
    timeoutMs: 4000, policy: 'default', argv: buildAgentArgv(profile), stdin: 'fixture',
    model, exactModel: Boolean(model), reasoningEffort, sessionId,
  }, () => {});
}

it('ships an opt-in mcode acp profile with no implicit approval, model or prompt on argv', () => {
  expect(profile).toMatchObject({ enabled: false, transport: 'acp', launch: { bin: 'mcode', args: ['acp'], parser: 'dsh-json' } });
  for (const policy of ['default','auto','accept-edits','bypass-permissions'] as const) {
    expect(buildAgentArgv(profile, { policy, model: target, prompt: 'do not put this on argv' })).toEqual(['mcode','acp']);
  }
});

it.each(['modern', 'legacy'] as const)('lists and applies the exact model and its own effort on %s protocol', async mode => {
  peer(mode);
  const directory = await listAcpModels(profile, tmpdir(), target);
  expect(directory).toMatchObject({ defaultModel: current, selectedModel: target });
  expect(directory.models.map(item => item.id)).toEqual([current, target]);
  expect(directory.models.find(item => item.id === target)?.reasoning?.levels.map(level => level.id)).toEqual(['low']);
  const result = await run(target, 'low');
  expect(result.ok, result.error).toBe(true);
  expect(result.output).toContain('fixture result');
}, 15000);

it.each(['empty-result', 'mismatch'] as const)('does not prompt if %s does not confirm the model', async mode => {
  peer(mode);
  const result = await run(target);
  expect(result.ok).toBe(false);
  expect(result.error).toContain('未确认');
  expect(result.output).not.toContain('fixture result');
}, 10000);

it('rejects an ambiguous display label and does not reuse an effort from the old model', async () => {
  peer('legacy');
  const missing = await listAcpModels(profile, tmpdir(), 'Worker');
  expect(missing.selectedModel).toBeUndefined();
  const label = await run('Worker');
  expect(label.ok).toBe(false);
  expect(label.error).toContain('精确模型 ID');
  const stale = await run(target, 'high');
  expect(stale.ok).toBe(false);
  expect(stale.error).toContain('思考深度');
}, 15000);

it('recovers the catalog from the same session when resume is explicitly negotiated', async () => {
  peer('resume');
  const result = await run(target, 'low', 'fixture');
  expect(result.ok, result.error).toBe(true);
  expect(result.output).toContain('fixture result');
}, 10000);

it.each([target, undefined])('does not silently start over after original session is rejected (model: %s)', async model => {
  peer('resume-rejected');
  const result = await run(model, undefined, 'fixture');
  expect(result.ok).toBe(false);
  expect(result.error).toContain('未另开会话');
}, 10000);

it.each(['effort-change','effort-loses-model'] as const)('requires same-model evidence after an effort change: %s', async mode => {
  peer(mode);
  const result = await run(target, 'high');
  if (mode === 'effort-change') {
    expect(result.ok, result.error).toBe(true);
    expect(result.output).toContain('fixture result');
  } else {
    expect(result.ok).toBe(false);
    expect(result.error).toContain('未确认同一模型');
    expect(result.output).not.toContain('fixture result');
  }
}, 10000);

it('does not invent a usable catalog from duplicates, invalid IDs or a non-listed default', () => {
  for (const state of [undefined, {models: models('unknown')}, {models:{currentModelId:current,availableModels:[
    {modelId:current,name:'a'},{modelId:current,name:'b'},
  ]}}, {models:{currentModelId:current,availableModels:[{modelId:'',name:'x'}]}}]) {
    expect(mcodeSessionModels(state)).toEqual({});
  }
});

it.each(['delayed-success','delayed-failure'] as const)('mcode transcript does not settle the node before its ACP receipt (%s)', async mode => {
  peer(mode);
  const signals: string[] = [];
  const result = await new AcpRunner().run({ runId:'mcode-delayed', nodeId:'T8', agentId:profile.id, bin:'mcode',
    cwd:tmpdir(), timeoutMs:650, timeoutMode:'idle', policy:'default', argv:buildAgentArgv(profile),
    stdin:'fixture', model:target, exactModel:true, onProcessStatus:phase => signals.push(phase),
  }, chunk => signals.push(JSON.parse(chunk).type));
  expect(signals).toContain('text');
  expect(signals).toContain('cli_quiet');
  expect(signals.indexOf('cli_quiet')).toBeGreaterThan(signals.indexOf('text'));
  expect(result.ok).toBe(mode === 'delayed-success');
  if (result.ok) expect(signals.indexOf('final')).toBeGreaterThan(signals.indexOf('cli_quiet'));
  else expect(signals).not.toContain('final');
}, 10000);
