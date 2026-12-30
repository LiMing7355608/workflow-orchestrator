import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  DEFAULT_AGENT_PROFILES, grantedModel, nodeRequestedModel, type AgentRunRequest, type ModelGrants, type RunFacts,
} from '@orchestrator/core';
import { generateDag } from '@orchestrator/planner';
import { AgentActivity, executionModels } from '../src/agent-activity.js';
import { buildApp } from '../src/app.js';
import { findReviewGrant, modelGrantsSchema, validateGrants } from '../src/model-grants.js';
import { dagFromFacts, diffDag } from '../src/amend.js';

const available = DEFAULT_AGENT_PROFILES.map(agent => ({ ...agent, availability: 'ready' as const }));
const code = available.find(item => item.id === 'opencode')!;
const pm = available.find(item => item.id === 'codex')!;
const grants: ModelGrants = {
  implement: [{ agentId: pm.id, model: 'test-ui' }, { agentId: code.id, model: 'local/test', reasoning: 'high' }],
  review: [{ agentId: code.id, model: 'local/test' }, { agentId: code.id, model: 'local/test', reasoning: 'low' }],
};
const levels = ['low', 'high', 'max'].map(id => ({ id, label: id }));
const model = { id: 'local/test', name: 'Test', reasoning: { levels } };
const task = { id: 'worker', type: 'implement' as const, title: '测试', agentId: code.id, modelSlot: 'I2',
  description: '', files: [], dependsOn: [], attempts: 0, maxAttempts: 2 };
const run: RunFacts = {
  id: 'grant-run', workspaceRoot: tmpdir(), title: '测试', createdAt: new Date().toISOString(), specVersion: 'v1.0',
  stage: 'execute', goal: '检查派发', summary: '', plannerAgentId: pm.id, implementAgentId: pm.id, reviewAgentId: code.id,
  nodes: { worker: task }, nodeOrder: [task.id], modelGrants: grants, roleModels: { plan: 'pm', implement: 'test-ui', review: 'local/test' },
};

it('rejects duplicate, unknown, unavailable, unconfirmed and option-like candidates before dispatch', async () => {
  const resolve = vi.fn(async (_agent, id) => id === model.id ? model : { id, name: id });
  expect(await validateGrants(grants, available, tmpdir(), resolve, true)).toBeUndefined();
  expect(modelGrantsSchema.safeParse({ ...grants, implement: [] }).success).toBe(false);
  expect(modelGrantsSchema.safeParse({ ...grants, review: [{...grants.review[0], argv: []}] }).success).toBe(false);
  const entry = grants.implement[1]!;
  for (const replacement of [{...entry, agentId:'missing'}, {...entry,model:'--other'}, {...entry,model:'local/test#max'},
    {...entry,reasoning:'new'}, grants.implement[0]!]) {
    const bad = { ...grants, implement: [grants.implement[0]!, replacement] };
    expect(await validateGrants(bad, available, tmpdir(), resolve, true)).toMatch(/实现 I2/);
  }
  expect(await validateGrants(grants, available, tmpdir(), async () => undefined, true)).toMatch(/精确 ID/);
  expect(await validateGrants(grants, available.map(a => ({...a, enabled:false})), tmpdir(), resolve, true)).toMatch(/启用/);
  expect(findReviewGrant(grants, { agentId: code.id, model: 'local/test', modelSlot: 'R2' })).toMatchObject({ reasoning: 'low' });
  expect(findReviewGrant(grants, { agentId: code.id, model: 'other', modelSlot: 'R2' })).toBeUndefined();
  expect(findReviewGrant(grants, { agentId: code.id, modelSlot: 'I2' })).toBeUndefined();
});

it('returns mismatched model slots to the PM for correction instead of substituting the first client', async () => {
  const prompts: string[] = [];
  const result = await generateDag('测试路径', available, {
    workspace: { prepare: async () => tmpdir(), release: async () => {} },
    runner: { run: async request => {
      prompts.push(request.prompt!);
      const node = { ...task, modelSlot: prompts.length === 1 ? 'R1' : 'I2' };
      return { ok: true, exitCode: 0, output: JSON.stringify({ title: '测试', nodes: [node] }) };
    }},
  }, { agentId: pm.id, modelGrants: grants });
  expect(result.attempts).toBe(2);
  expect(prompts[0]).toContain('"modelSlot":"I2"');
  expect(prompts[1]).toContain('同一行');
  expect(result.dag.nodes[0]).toMatchObject({ agentId: code.id, modelSlot: 'I2' });
  expect(nodeRequestedModel(run,task,code)).toMatchObject({ model:'local/test' });
  expect(grantedModel(grants, { ...task, agentId: pm.id })).toBeUndefined();
  const dag = dagFromFacts(run);
  const changed = diffDag(dag, { ...dag, nodes: [{ ...task, modelSlot: 'I1', agentId: pm.id }] }, run);
  expect(changed.applied).toHaveLength(0);
  expect(changed.rejected[0]?.reason).toMatch(/席位/);
});

it('requires exact ACP model IDs for a named PM, without changing legacy or client-default selection', async () => {
  const acp = available.find(item => item.id === 'dsh-acp')!;
  const planning = { ...run, plannerAgentId: acp.id };
  const launch = vi.fn(async (_req: AgentRunRequest) => ({ ok: true, output: '', exitCode: 0 }));
  const runner = new AgentActivity(() => planning, () => {}).observe({ run: launch }, () => acp, async () => undefined);
  const input: AgentRunRequest = { runId: run.id, nodeId: 'plan-1', agentId: acp.id, model: 'pm',
    bin: acp.launch.bin, argv: [], prompt: '拆解', cwd: tmpdir(), timeoutMs: 10000, policy: 'default' };
  expect((await runner.run(input, () => {})).ok).toBe(true);
  expect(launch.mock.calls[0]![0]).toMatchObject({ model: 'pm', exactModel: true });
  expect((await runner.run({ ...input, model: 'other' }, () => {})).ok).toBe(false);
  planning.modelGrants = undefined;
  await runner.run(input, () => {});
  expect(launch.mock.calls[1]![0].exactModel).toBeUndefined();
  planning.modelGrants = grants;
  planning.roleModels = {};
  await runner.run({ ...input, model: undefined }, () => {});
  expect(launch.mock.calls[2]![0].exactModel).toBeUndefined();
});

it('checks a MiniMax retry on its own ACP session even when a separate catalog cannot respond', async () => {
  const agent = { ...available.find(a => a.id === 'mcode')!, enabled:true };
  const job = { ...run, nodes: { worker: { ...task, agentId: agent.id } },
    modelGrants: { ...grants, implement: [grants.implement[0]!, { ...grants.implement[1]!, agentId: agent.id }] } };
  const launch = vi.fn(async (_req: AgentRunRequest) => ({ ok:true, output:'', exitCode:0 }));
  const probe = vi.fn(async () => undefined);
  const runner = new AgentActivity(() => job, () => {}).observe({ run:launch }, () => agent, probe, true);
  const input: AgentRunRequest = {runId:run.id, nodeId:task.id, agentId:agent.id, model:model.id,
    sessionId:'retry', bin:'mcode', argv:['acp'], prompt:'复核', cwd:tmpdir(), timeoutMs:10000, policy:'default'};
  expect((await runner.run(input, () => {})).ok).toBe(true);
  expect(probe).not.toHaveBeenCalled();
  expect(launch.mock.calls[0]![0]).toMatchObject({sessionId:'retry', model:model.id, exactModel:true, reasoningEffort:'high'});
  expect((await runner.run({...input, model:'other'}, () => {})).ok).toBe(false);
  expect(launch).toHaveBeenCalledTimes(1);
});

it('pins worker, dialogue and checker effort to the selected row; missing levels fail closed', async () => {
  const observed = new AgentActivity(() => run, () => {});
  const launch = vi.fn(async (_req: AgentRunRequest) => ({ok:true,output:'',exitCode:0}));
  let missing = false;
  const runner = observed.observe({ run: launch }, () => code, async () => missing ? { ...model, reasoning: undefined } : model, true);
  const input: AgentRunRequest = { runId: run.id, nodeId: task.id, agentId: code.id, model: model.id,
    bin: 'opencode', argv: ['opencode','run','-m',model.id], prompt: '验收', cwd: tmpdir(), timeoutMs:10000, policy:'default' };
  const invoke = (changes: Partial<AgentRunRequest> = {}) => runner.run({ ...input, ...changes }, () => {});
  expect((await invoke()).ok).toBe(true);
  expect(launch.mock.calls[0]![0]).toMatchObject({model:model.id,reasoningEffort:'high',exactModel:true,argv:['opencode','run','-m','local/test#high']});
  expect((await invoke({ nodeId: 'dialogue-chat', dialogueNodeId: task.id })).ok).toBe(true);
  expect(launch.mock.calls[1]![0].reasoningEffort).toBe('high');
  expect((await invoke({ nodeId: 'check-plan' })).ok).toBe(true);
  expect(launch.mock.calls[2]![0].reasoningEffort).toBeUndefined();
  expect((await invoke({ nodeId: 'check-retry', reviewModelSlot:'R2' })).ok).toBe(true);
  expect(launch.mock.calls[3]![0].reasoningEffort).toBe('low');
  expect((await invoke({model:'different'})).ok).toBe(false);
  expect((await invoke({nodeId:'check-invalid',reviewModelSlot:'I2'})).ok).toBe(false);
  missing = true;
  expect((await invoke()).ok).toBe(false);
  expect(launch).toHaveBeenCalledTimes(4);
});

it('previews one pinned table on the default host, denies ungranted retry and keeps it through a scoped PM replan and approval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'model-grants-'));
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  try {
    const {app, store} = await buildApp({logPath:join(root,'logs','events.jsonl'),logger:false});
    try {
      const table = { implement: [{agentId:code.id,model:'local/worker'}], review:[{agentId:pm.id,model:'test-review'}] };
      const payload = { title:'计划',goal:'处理订单',workspaceRoot:root,plannerAgentId:pm.id,modelGrants:table,reviewPlan:false };
      const post = (url: string, body: object) => app.inject({ method:'POST',url,payload:body });
      expect((await post('/api/runs',{...payload,dag:{}})).statusCode).toBe(422);
      expect((await post('/api/runs',{...payload,plannerAgentId:undefined})).statusCode).toBe(422);
      expect((await post('/api/runs',{...payload,modelGrants:grants})).statusCode).toBe(422);
      const created = await post('/api/runs',payload);
      expect(created.statusCode,created.body).toBe(201);
      const id = created.json().id;
      const endpoint = '/api/runs/' + id + '/plan-review';
      await vi.waitFor(() => expect(store.snapshot.runs[id]?.planDraft,JSON.stringify(store.snapshot.runs[id]?.planFailure)).toBeDefined(),{timeout:6500});
      const draft = (await app.inject(endpoint)).json();
      expect(draft.modelGrants).toEqual(table);
      expect(draft.dag.nodes).toEqual(expect.arrayContaining([
        expect.objectContaining({ type:'implement',agentId:code.id,modelSlot:'I1' }),
        expect.objectContaining({ type:'review',agentId:pm.id,modelSlot:'R1' }),
      ]));
      expect((await post(endpoint+'/retry',{revision:draft.revision,agentId:code.id,model:'bad'})).statusCode).toBe(422);
      const edited = await post(endpoint+'/edit',{revision:draft.revision,nodes:[{id:draft.dag.nodes[0].id,title:'检查单据'}]});
      expect(edited.statusCode,edited.body).toBe(409);
      expect(edited.json().error).toBe('pm_dialogue_only');
      const target=draft.dag.nodes[0].id,feedback={text:'请检查单据',nodeId:target,draftRevision:draft.revision};
      expect((await post('/api/runs/'+id+'/messages',feedback)).statusCode).toBe(200);
      await vi.waitFor(()=>expect(store.snapshot.runs[id]?.planDraft?.revision).toMatch(/.+/));
      await vi.waitFor(async()=>expect((await app.inject(endpoint)).json().revision).not.toBe(draft.revision));
      const reviewed=(await app.inject(endpoint)).json();expect(reviewed.modelGrants).toEqual(table);
      expect(store.eventsForRun(id)).toContainEqual(expect.objectContaining({type:'orchestrator.message',feedbackNodeId:target,text:feedback.text}));
      const approval = await post(endpoint+'/approve',{revision:reviewed.revision});
      expect(approval.statusCode,approval.body).toBe(200);
      await vi.waitFor(() => expect(store.snapshot.runs[id]?.nodes['review-core']?.finishedAt).toBeDefined(),{timeout:6000});
      const detail = (await app.inject('/api/runs/'+id)).json();
      expect(detail.modelGrants).toEqual(table);
      expect(detail.nodes).toEqual(expect.arrayContaining([
        expect.objectContaining({ modelSlot:'I1',dispatch:expect.objectContaining({ requestedModel:'local/worker' }) }),
        expect.objectContaining({ modelSlot:'R1',dispatch:expect.objectContaining({ requestedModel:'test-review' }) }),
      ]));
      // The last review receipt precedes output and approval persistence. Drain the
      // run before removing its workspace, especially on Windows CI.
      expect((await post('/api/runs/'+id+'/pause',{})).statusCode).toBe(200);
    } finally { await app.close(); }
  } finally { vi.unstubAllEnvs(); await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}); }
},20000);

it('keeps only the latest worker model in this attempt when old calls settle late', () => {
  const at = (s: number) => '2026-01-01T00:00:0' + s + '.000Z';
  const current = { ...run, nodes: { worker: { ...task, startedAt: at(2), finishedAt: at(6) } } };
  const usage = (id: string, start: number, activityRole = 'implement') => ({
    type: 'agent.usage' as const, runId: run.id, at: at(7),
    record: { id, agentId: code.id, nodeId: task.id, activityRole, title: task.title, startedAt: at(start),
      status: 'completed' as const, requestedModel: id, reportedModel:'provider-'+id, reasoning: { mode: 'fixed', level: 'high', label: '高' } },
  });
  const events = [usage('new', 4), usage('old', 3), usage('chat', 5, 'dialogue'), usage('later', 7)];
  expect(executionModels(current, events).get(task.id)).toMatchObject({ model: 'new', requestedModel:'new',reportedModel:'provider-new',reasoning: { level: 'high' } });
  expect(executionModels(current, [usage('prior', 1)]).size).toBe(0);
});
