import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { NodeFacts, RunFacts } from '@orchestrator/core';
import { buildApp } from '../src/app';
import { WorkflowTemplates, templateDag } from '../src/workflow-templates';

const cleanup: string[] = [];
const timestamp = '2026-11-01T00:00:00.000Z';
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const path of cleanup.splice(0)) {
    if (path.startsWith(join(tmpdir(), 'wf-template-'))) await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function fixture(root: string): RunFacts {
  const node: NodeFacts = {
    id: 'impl', title: '实现', type: 'implement', description: '实现缓存', files: ['src/**'],
    dependsOn: [], acceptance: ['重启后读取原值'], deliverables: [{ path: 'src/impl.md' }],
    agentId: 'old-agent', executor: 'original-actor', attempts: 5, maxAttempts: 3,
    startedAt: timestamp, finishedAt: timestamp, publishedCommit: 'c'.repeat(40), nativeSessionId: 'old-session',
  };
  return { id: 'run-original', title: '原案例', summary: 'old-summary', goal: 'old-goal',
    workspaceRoot: root, specVersion: 'v1.0', stage: 'execute', createdAt: timestamp, completedAt: timestamp,
    frozenAt: timestamp, nodeOrder: [node.id], nodes: { impl: node } };
}

it('持久化模板不包含运行目录、执行事实、角色绑定或原目标', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-template-'));
  cleanup.push(root);
  const original = fixture(root);
  const dag = templateDag(original, '项目模板');
  const copy = JSON.stringify(dag);
  for (const old of ['old-agent', 'old-session', 'original-actor', 'startedAt', 'publishedCommit', 'old-goal', 'old-summary', 'workspaceRoot']) {
    expect(copy).not.toContain(old);
  }
  expect(dag.nodes[0]?.acceptance).toEqual(['重启后读取原值']);
  const saved = await new WorkflowTemplates(root).save(original, '项目模板', timestamp);
  expect(await new WorkflowTemplates(root).list()).toEqual([saved]);
  expect((await new WorkflowTemplates(root).get(saved.id))?.dag).toEqual(JSON.parse(JSON.stringify(dag)));
  expect(await new WorkflowTemplates(root).get('../events')).toBeUndefined();
});

it('运行中不能存模板；使用模板只能得到新草案，必须重新配置和人工确认', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-template-'));
  cleanup.push(root);
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  const { app, store } = await buildApp({ logPath: join(root, 'events.jsonl'), logger: false });
  try {
    const original = fixture(root);
    const partial = { ...original, id: 'run-unfinished', completedAt: undefined,
      nodes: { impl: { ...original.nodes.impl!, finishedAt: undefined } } };
    await store.emit({ type: 'run.created', runId: partial.id, at: timestamp, run: partial });
    await store.emit({ type: 'run.created', runId: original.id, at: timestamp, run: original });
    expect((await app.inject({ method: 'POST', url: '/api/runs/run-unfinished/workflow-template',
      payload: { name: '不应保存' } })).statusCode).toBe(409);
    const save = await app.inject({ method: 'POST', url: '/api/runs/run-original/workflow-template', payload: { name: '复用实现' } });
    expect(save.statusCode).toBe(201);
    const templateId = save.json().id;
    expect((await app.inject('/api/workflow-templates')).json()).toContainEqual(save.json());
    const previewUrl = '/api/workflow-templates/' + templateId;
    const response = await app.inject(previewUrl);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.statusCode).toBe(200);
    const preview = response.json();
    expect(preview).toMatchObject({ id:templateId, name:'复用实现', nodes:[{
      id:'impl', type:'implement', rank:1, dependsOn:[], acceptance:['重启后读取原值'],deliverables:[{path:'src/impl.md'}],
    }] });
    expect(preview.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(response.body).not.toMatch(/old-agent|old-goal|old-session|workspaceRoot|publishedCommit/);
    expect((await app.inject('/api/workflow-templates/invalid')).statusCode).toBe(404);
    const create = (workspaceRoot?: string, approvedPreview = preview.revision) => app.inject({ method: 'POST', url: '/api/runs',
      payload: { title: '新运行', goal: '本次独立目标', templateId, templateRevision:approvedPreview, reviewPlan: false, workspaceRoot, implementAgentId: 'codex' } });
    expect((await create()).statusCode).toBe(400);
    const savedPath = join(root,'workflow-templates',templateId+'.json');
    const savedSource = await readFile(savedPath,'utf8');
    const changed = JSON.parse(savedSource);
    changed.dag.nodes[0].acceptance=['新版验收条件'];
    await writeFile(savedPath,JSON.stringify(changed));
    const refreshed = (await app.inject(previewUrl)).json();
    expect(refreshed.revision).not.toBe(preview.revision);
    const beforeStale = Object.keys(store.snapshot.runs).sort();
    const stalePath = join(root,'stale');
    const stale = await create(stalePath);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('template_preview_changed');
    await expect(access(stalePath)).rejects.toThrow();
    expect(Object.keys(store.snapshot.runs).sort()).toEqual(beforeStale);
    await writeFile(savedPath,savedSource);
    const created = await create(join(root, 'second'));
    expect(created.statusCode).toBe(201);
    const runId = created.json().id;
    expect(runId).not.toBe(original.id);
    expect(created.json()).toMatchObject({ status: 'waiting_for_boss', nodes: [], reviewPlan: true });
    const draftUrl = '/api/runs/' + runId + '/plan-review';
    const draft = (await app.inject(draftUrl)).json();
    expect(draft.preflight.firstDispatch).toMatchObject({ eligible: ['impl'], occupied: [], waiting: [] });
    expect(draft.dag.nodes).toMatchObject([{ id: 'impl', agentId: 'codex', acceptance: ['重启后读取原值'] }]);
    expect(JSON.stringify(draft)).not.toMatch(/old-session|old-agent|publishedCommit/);
    expect(store.eventsForRun(runId).map((item) => item.type)).toEqual(['run.created', 'plan.drafted']);
    expect((await app.inject({ method: 'POST', url: draftUrl + '/approve', payload: { revision: draft.revision } })).statusCode).toBe(200);
    expect(store.eventsForRun(runId).map((item) => item.type)).toContain('run.frozen');
    await vi.waitFor(() => expect(store.snapshot.runs[runId]?.completedAt).toBeDefined(), { timeout: 8000 });
  } finally {
    await app.close();
  }
}, 20_000);

it('模板只绑定本次唯一授权的模型；不重跑 PM、不截断候选，不沿用旧席位', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-template-'));
  cleanup.push(root);
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  const original = fixture(root);
  original.nodes.impl!.modelSlot = 'I3';
  original.nodes.review = {
    ...original.nodes.impl!, id: 'review', type: 'review', title: '复核', files: [], deliverables: [],
    dependsOn: ['impl'], modelSlot: 'R4',
  };
  original.nodeOrder.push('review');
  const templates = new WorkflowTemplates(root);
  const { id: templateId } = await templates.save(original, '复用评审', timestamp);
  const path = join(root, 'workflow-templates', templateId + '.json');
  const source = await readFile(path, 'utf8');
  expect(source).not.toMatch(/modelSlot|old-agent/);
  // Older saved templates can still have a slot from a different run's permission table.
  const legacy = JSON.parse(source);
  legacy.dag.nodes[0].modelSlot = 'I3';
  legacy.dag.nodes[1].modelSlot = 'R4';
  await writeFile(path, JSON.stringify(legacy));
  expect(JSON.stringify((await templates.get(templateId))?.dag)).not.toContain('modelSlot');
  const { app, store } = await buildApp({ logPath: join(root, 'events.jsonl'), logger: false });
  try {
    const table = {
      implement: [{ agentId: 'opencode', model: 'local/worker' }],
      review: [{ agentId: 'codex', model: 'test-review' }],
    };
    const { revision } = (await app.inject('/api/workflow-templates/' + templateId)).json();
    const workspaceRoot = join(root, 'new');
    const create = (modelGrants: typeof table) => app.inject({ method: 'POST', url: '/api/runs',
      payload: { title: '新的评审', goal: '维护缓存', templateId, templateRevision: revision, reviewPlan: false,
        workspaceRoot, plannerAgentId: 'codex', modelGrants,
        implementAgentId: 'old-agent', reviewAgentId: 'old-agent', roleModels: { implement: 'old-model' } } });
    for (const role of ['implement', 'review'] as const) {
      const rejected = await create({ ...table, [role]: [...table[role], { agentId: 'codex', model: 'extra' }] });
      expect(rejected.statusCode).toBe(422);
      expect(rejected.json().message).toMatch(/各选一个/);
    }
    await expect(access(workspaceRoot)).rejects.toThrow();
    const created = await create(table);
    expect(created.statusCode, created.body).toBe(201);
    const runId = created.json().id;
    expect(store.eventsForRun(runId).map(item => item.type)).toEqual(['run.created', 'plan.drafted']);
    const url = '/api/runs/' + runId + '/plan-review';
    const draft = (await app.inject(url)).json();
    expect(draft).toMatchObject({ modelGrants: table, attempts: 0, verification: { status: 'manual' }, dag: { nodes: [
      { id: 'impl', agentId: 'opencode', modelSlot: 'I1' },
      { id: 'review', agentId: 'codex', modelSlot: 'R1', dependsOn: ['impl'] },
    ] } });
    const approved = await app.inject({ method: 'POST', url: url + '/approve', payload: { revision: draft.revision } });
    expect(approved.statusCode, approved.body).toBe(200);
    await vi.waitFor(() => expect(store.snapshot.runs[runId]?.nodes.review?.finishedAt).toBeDefined(), { timeout: 8000 });
    const detail = (await app.inject('/api/runs/' + runId)).json();
    expect(detail).toMatchObject({ modelGrants: table, nodes: [
      { modelSlot: 'I1', dispatch: { requestedModel: 'local/worker' } },
      { modelSlot: 'R1', dispatch: { requestedModel: 'test-review' } },
    ] });
  } finally {
    await app.close();
  }
}, 20_000);
