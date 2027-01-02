import { mkdir, readFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRunner, AgentRunRequest } from '@orchestrator/core';
import { expect, it, vi } from 'vitest';
import { reportDigest } from '../src/meeting-human-brief.js';
import { buildApp, type AppContext } from '../src/app.js';

const team = [
  { name: '前端开发', positioning: '先看小屏', responsibility: '实现借用登记', prompt: '先检查键盘能否操作表单。' },
  { name: '集成验收', positioning: '从异常输入出发', responsibility: '核对重复预约', prompt: '先核对重试时的冲突提示。' },
  { name: '后端开发', positioning: '优先考虑幂等性', responsibility: '定义登记数据', prompt: '明确设备编号唯一约束。' },
];
const modelGrants = {
  implement: [{ agentId: 'codex', model: 'spare' }, { agentId: 'opencode', model: 'local/prototype' }],
  review: [{ agentId: 'opencode', model: 'local/checker' }, { agentId: 'codex', model: 'acceptance' }],
};
const promptOf = (req: AgentRunRequest) => req.prompt ?? req.stdin ?? req.argv.join('\n');
const answer = (value: object) => ({ ok: true, exitCode: 0, output: JSON.stringify(value) });

// Real meeting, planner, draft approval, journal recovery and task dispatcher. Only the
// transport is substituted, so the assertions inspect prompts and models at the CLI boundary.
it.each(['trial', 'formal'] as const)('keeps the %s plan and independent model grants through replanning and restart, never imports the meeting roster', async (mode) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pm-meeting-')));
  const workspaceRoot = join(root, 'project');
  const logPath = join(root, 'runtime', 'events.jsonl');
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  vi.stubEnv('AGENT_DATA_DIR', join(root, 'runtime'));
  vi.stubEnv('AGENT_WORKTREE_DIR', join(root, 'worktrees'));
  vi.stubEnv('AGENT_ARTIFACT_DIR', join(root, 'artifacts'));
  const calls: AgentRunRequest[] = [];
  const plans: AgentRunRequest[] = [];
  const runner: AgentRunner = { async run(req) {
    calls.push(req);
    const prompt = promptOf(req);
    if (prompt.startsWith('WORKFLOW_MEETING_INDEPENDENT_JSON')) return answer({ approach: '先核对本地登记。', findings: [] });
    if (prompt.startsWith('WORKFLOW_MEETING_DELIVERY_JSON')) return answer({
      summary: '先做本地登记。', scope: ['登记'], exclusions: [], userFlows: ['选择设备，提交登记'],
      architecture: ['单页'], rollout: ['离线验收'], tasks: [{
        id: 'T1', title: '登记原型', stage: '开发', owner: '前端开发', objective: '可以登记',
        steps: ['准备模拟设备'], dependsOn: [], artifacts: ['prototype.txt'],
        acceptance: [{ procedure: '提交登记', expected: '显示编号' }], state: mode === 'trial' ? 'conditional' : 'ready',
      }],
    });
    if (prompt.includes('PLANNER_OUTPUT_JSON')) {
      plans.push(req);
      // Even an originally valid meeting seat is not a newly authorized role.
      // Nor may a model granted to another CLI be dispatched.
      return answer({ title: '登记原型', nodes: [
        { id: 'prototype', title: '制作原型', type: 'implement', files: ['prototype.txt'],
          deliverables: [{ path: 'prototype.txt' }], acceptance: ['显示编号'], agentId: 'opencode',
          ...(plans.length === 1 ? { meetingRoleId: 'M1' } : {}), modelSlot: plans.length === 2 ? 'I1' : 'I2' },
        { id: 'catalog', title: '产出设备数据', type: 'implement', files: ['catalog.txt'],
          deliverables: [{ path: 'catalog.txt' }], acceptance: ['具有设备编号'], agentId: 'opencode',
          modelSlot: 'I2' },
        { id: 'verify', title: '核对登记', type: 'review', dependsOn: ['prototype', 'catalog'], acceptance: ['重复登记有提示'],
          agentId: 'codex', modelSlot: 'R2' },
        { id: 'approval', title: '人工复核', type: 'approval', dependsOn: ['verify'] },
        { id: 'merge', title: '集成', type: 'route', action: 'merge', dependsOn: ['approval'] },
      ] });
    }
    if (prompt.startsWith('WORKFLOW_PLAN_CHECK_JSON')) return answer({ summary: '核对完成', findings: [] });
    if (req.nodeId === 'prototype' || req.nodeId === 'catalog') {
      await writeFile(join(req.cwd, req.nodeId + '.txt'), '模拟设备 001');
      return { ok: true, exitCode: 0, output: '已保存原型。' };
    }
    if (req.nodeId === 'verify') return { ok: true, exitCode: 0, output: 'VERDICT: APPROVED' };
    throw new Error('Unexpected call: ' + req.nodeId);
  } };
  let ctx: AppContext | undefined;
  const boot = () => buildApp({ logPath, logger: false, runner });
  const post = (url: string, payload?: object) => ctx!.app.inject({ method: 'POST', url, payload });
  const get = async (url: string) => (await ctx!.app.inject(url)).json();
  try {
    await mkdir(workspaceRoot);
    ctx = await boot();
    const actor = { agentId: 'codex', model: 'discussion-only' };
    const settings = { title: '设备预约', agenda: '核对离线实验', mode: 'manual', host: actor,
      roles: team.map(role => ({ ...role, ...actor })) };
    const meeting = await post('/api/meetings', { ...settings, workspaceRoot });
    expect(meeting.statusCode, meeting.body).toBe(201);
    const meetingUrl = '/api/meetings/' + meeting.json().id;
    await post(meetingUrl + '/discuss');
    await vi.waitFor(async () => expect((await get(meetingUrl)).status).toBe('complete'), { timeout: 7000 });
    const room = await get(meetingUrl);
    expect(room.runHandoff).toBe(mode === 'trial' ? 'trial' : 'confirmed');
    const input = { title: room.title, goal: '验证登记', workspaceRoot, sourceMeetingId: room.id,
      sourceMeetingTrial: mode === 'trial', sourceMeetingRound: room.focused.number, sourceMeetingRevision: room.revision, sourceMeetingUpdatedAt: room.updatedAt, sourceMeetingReportSha256: reportDigest(room.report),
      plannerAgentId: 'codex', roleModels: { plan: 'coordinator' }, modelGrants, reviewPlan: false };
    const beforeCreateCalls=calls.length, existingRuns=Object.keys(ctx.store.snapshot.runs);
    expect((await post('/api/runs', { ...input, specId:'unrelated-interview' })).statusCode).toBe(400);
    expect((await post('/api/runs', { ...input, sourceMeetingRevision: room.revision + 1 })).statusCode).toBe(409);
    expect((await post('/api/runs', { ...input, sourceMeetingUpdatedAt: '2000-01-01T00:00:00.000Z' })).statusCode).toBe(409);
    expect((await post('/api/runs', { ...input, sourceMeetingReportSha256: '0'.repeat(64) })).statusCode).toBe(409);
    expect(Object.keys(ctx.store.snapshot.runs)).toEqual(existingRuns);
    expect(calls.length).toBe(beforeCreateCalls);
    const created = await post('/api/runs', input);
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().meetingTeam).toBeUndefined();
    const id = created.json().id;
    const runUrl = '/api/runs/' + id;
    const draftUrl = runUrl + '/plan-review';
    const awaitDraft = async (oldRevision?: string) => {
      await vi.waitFor(() => {
        const facts = ctx!.store.snapshot.runs[id];
        expect(facts?.planDraft, JSON.stringify(facts?.planFailure)).toBeDefined();
        expect(facts!.planDraft!.revision).not.toBe(oldRevision);
      }, { timeout: 7500 });
      return get(draftUrl);
    };
    const initial = await awaitDraft();
    expect(plans.length).toBe(3);
    expect(initial.dag.nodes.slice(0, 3)).toMatchObject([
      { modelSlot: 'I2' }, { modelSlot: 'I2' }, { modelSlot: 'R2' },
    ]);
    expect(initial.meetingTeam).toBeUndefined();
    expect(initial.dag.nodes.every((n:{meetingRoleId?:string})=>!n.meetingRoleId)).toBe(true);
    expect(calls.some(req => ['prototype', 'catalog', 'verify'].includes(req.nodeId))).toBe(false);
    const spec=await readFile(join(workspaceRoot,'.workflow-orchestrator','runs',id,'spec.md'),'utf8');
    expect(spec).toContain(room.report.trim());
    expect(spec).toContain('前端开发'); // original owner in the confirmed planning document, not an execution role
    const changedRoles = settings.roles.map(role => ({ ...role, prompt: '会后变更，不应影响已创建的运行。' }));
    // Completion is persisted before the background task releases its mutation guard.
    // Retry only the transient busy response; a successful update is never repeated.
    await vi.waitFor(async () => {
      const changed = await post(meetingUrl + '/settings', { ...settings, revision: room.revision, roles: changedRoles });
      expect(changed.statusCode, changed.body).toBe(200);
    }, { timeout: 3000, interval: 25 });
    const instruction = '先验证离线录入。';
    const message = await post(runUrl + '/messages', { text: instruction });
    expect(message.statusCode, message.body).toBe(200);
    const updated = await awaitDraft(initial.revision);
    expect(plans.at(-1)).toMatchObject({ agentId: 'codex', model: 'coordinator' });
    const plan = promptOf(plans.at(-1)!);
    expect(plan).toContain(instruction);
    for (const role of team) {
      expect(plan).not.toContain(role.prompt);
      expect(plan).not.toContain(role.responsibility);
    }
    expect(plan).not.toContain('会议角色交接');
    expect(plan).toContain('不是执行 Agent、模型或权限授权');
    expect(plan).toContain('local/prototype');
    const checker = calls.find(req => promptOf(req).startsWith('WORKFLOW_PLAN_CHECK_JSON'));
    expect(checker).toMatchObject({ ...modelGrants.review[0]!, exactModel: true });
    expect(plan).not.toContain('discussion-only');
    await ctx.app.close();
    ctx = await boot();
    const edit = await post(draftUrl + '/edit', { revision: updated.revision, nodes: [{ id: 'catalog', title: '准备登记数据' }] });
    expect(edit.statusCode, edit.body).toBe(409);
    expect(edit.json().error).toBe('pm_dialogue_only');
    expect((await post(runUrl+'/messages',{text:'请准备登记数据',nodeId:'catalog',draftRevision:initial.revision})).statusCode).toBe(409);
    const scoped=await post(runUrl+'/messages',{text:'请准备登记数据',nodeId:'catalog',draftRevision:updated.revision});
    expect(scoped.statusCode,scoped.body).toBe(200);
    const revision=(await awaitDraft(updated.revision)).revision;
    expect(ctx.store.eventsForRun(id)).toContainEqual(expect.objectContaining({type:'orchestrator.message',feedbackNodeId:'catalog',text:'请准备登记数据'}));
    expect(promptOf(plans.at(-1)!)).toContain('关于草案节点「catalog」');
    expect(await get(runUrl + '/meeting-trace')).toMatchObject({ mode, unavailable: false, meetings: [{ current: 'changed' }] });
    expect((await post(draftUrl + '/approve', { revision: initial.revision })).statusCode).toBe(409);
    const approval = await post(draftUrl + '/approve', { revision });
    expect(approval.statusCode, approval.body).toBe(200);
    await vi.waitFor(() => expect(ctx!.store.snapshot.runs[id]?.nodes.verify?.verdict).toBe('approved'), { timeout: 7000 });
    const detail = await get(runUrl);
    expect(detail.modelGrants).toEqual(modelGrants);
    expect(detail.meetingTeam).toBeUndefined();
    expect(detail.nodes.every((n:{meetingRoleId?:string})=>!n.meetingRoleId)).toBe(true);
    expect(detail.nodes.slice(0, 3)).toMatchObject([
      { id: 'prototype', modelSlot: 'I2', dispatch: { requestedModel: 'local/prototype' } },
      { id: 'catalog', modelSlot: 'I2', dispatch: { requestedModel: 'local/prototype' } },
      { id: 'verify', modelSlot: 'R2', dispatch: { requestedModel: 'acceptance' } },
    ]);
    const activity = await get('/api/agents/activity?runId=' + id);
    // Shared CLI + same model, but execution context comes from authorized task scopes only.
    for (const [index, node] of ['prototype', 'verify', 'catalog'].entries()) {
      const work = calls.filter(req => req.nodeId === node);
      expect(work.length).toBe(1);
      const target = node === 'verify' ? modelGrants.review[1]! : modelGrants.implement[1]!;
      expect(work[0]).toMatchObject({ ...target, exactModel: true, policy: node === 'verify' ? 'default' : 'accept-edits' });
      const prompt = promptOf(work[0]!);
      expect(prompt).not.toContain('会议角色交接');
      for (const member of team) expect(prompt).not.toContain(member.prompt);
      expect(prompt).not.toContain(changedRoles[0]!.prompt);
      expect(JSON.stringify(detail)).not.toContain(team[index]!.prompt);
      expect(activity.intervals).toContainEqual(expect.objectContaining({ nodeId: node, ...target }));
    }
    const { channels } = await get(runUrl + '/members/opencode/channels');
    expect(channels).not.toContainEqual(expect.objectContaining({ available: true }));
    const count = calls.length;
    for (const endpoint of ['roles/product', 'roles/engineering', 'roles/review', 'nodes/prototype', 'nodes/verify']) {
      expect((await post(runUrl + '/' + endpoint + '/messages', { text: '直连' })).statusCode).toBe(409);
    }
    expect((await post(runUrl + '/nodes/prototype/messages', { text: '下次执行', applyOnNextRun: true })).statusCode).toBe(409);
    expect(calls.length).toBe(count);
  } finally {
    await ctx?.app.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30000);
