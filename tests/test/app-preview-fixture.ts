import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentRunner } from '@orchestrator/core';
import { buildApp } from '@orchestrator/server';
import { expect, vi } from 'vitest';

// Only the external CLI is replayed. The orchestration, branch/receipt creation,
// persisted run, exported ZIP and localhost preview service must all be real.
export const demoTitle = '社团招新 · 现场签到';
const html = (script: string) => `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>${demoTitle}</title>
<style>body{margin:12%;font:18px system-ui;color:#183958;background:#f4f8ff}
button{background:#1554af;border:0;color:white;padding:12px 22px;border-radius:8px;font:inherit}</style>
<main><p>校园志愿者协会</p><h1>新成员见面会</h1><p>已签到 <output>0</output> 人</p>
<button>确认签到</button></main><script src="./${script}"></script></html>`;
const js = `document.querySelector('button').onclick = () => {
  const count = document.querySelector('output');
  count.value = String(Number(count.value) + 1);
};`;
export const grants = {
  implement: [{ agentId: 'codex', model: 'qa-web' }, { agentId: 'opencode', model: 'qa/qa-alt' }],
  review: [{ agentId: 'codex', model: 'qa-review' }],
};

export async function until<T>(label: string, probe: () => Promise<T | undefined>, timeout = 30_000): Promise<T> {
  const deadline = Date.now() + timeout;
  do {
    const value = await probe();
    if (value !== undefined) return value;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error('等待超时：' + label);
}

export async function createTestRoot() {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'wf-preview-'));
  const data = join(root, 'data');
  await mkdir(data);
  vi.stubEnv('AGENT_DATA_DIR', data);
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'git');
  for (const key of ['AGENT_WORKTREE_DIR', 'AGENT_TARGET_DIR', 'AGENT_ARTIFACT_DIR', 'AGENT_WEB_DIR',
    'PLANNER_AGENT_ID', 'EVENT_LOG_PATH', 'LOCK_PATH', 'PROCESS_DIR']) vi.stubEnv(key, undefined);
  return {
    root, data,
    async close() {
      vi.unstubAllEnvs();
      if (dirname(root) !== parent || !basename(root).startsWith('wf-preview-') ||
          (await lstat(root)).isSymbolicLink() || (await realpath(root)) !== root) {
        throw new Error('非本次隔离测试目录，拒绝清理');
      }
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    },
  };
}

export type TestRoot = Awaited<ReturnType<typeof createTestRoot>>;

export async function demo(ctx: TestRoot, scenario: 'ready' | 'broken' | 'docs') {
  const repo = join(ctx.root, scenario);
  const project = join(repo, '社团 A');
  const title = scenario === 'ready' ? demoTitle : scenario === 'broken' ? '签到页 · 缺失脚本' : '签到页 · 仅有文档';
  await mkdir(project, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { windowsHide: true });
  git('init', '-q');
  await writeFile(join(project, 'index.html'), '同名草稿内容不可出现在集成版');
  await writeFile(join(repo, 'other.txt'), '其他社团内容');
  git('add', '.');
  git('commit', '-qm', 'seed');

  const files: Record<string, string> = scenario === 'ready' ? { 'index.html': html('checkin.js'), 'checkin.js': js }
    : scenario === 'broken' ? { 'index.html': html('missing.js') } : { 'guide.md': '项目说明，不是可启动应用。' };
  const dag = {
    title,
    nodes: [
      { id: 'web', type: 'implement', title: '制作签到页', files: Object.keys(files),
        agentId: scenario === 'ready' ? 'opencode' : 'codex',
        ...(scenario === 'ready' && { modelSlot: 'I2' }),
        deliverables: Object.keys(files).map(path => ({ path })), acceptance: ['页面主标题为新成员见面会'] },
      { id: 'review', type: 'review', title: '核对标题', agentId: 'codex', dependsOn: ['web'],
        ...(scenario === 'ready' && { modelSlot: 'R1' }), acceptance: ['检查见面会标题'] },
      { id: 'gate', type: 'approval', title: '人工验收', dependsOn: ['review'], executor: 'owner' },
      { id: 'ship', type: 'route', action: 'merge', title: '发布签到页', dependsOn: ['gate'] },
    ],
  };
  const calls: Array<{ node: string; model?: string; agent: string }> = [];
  const runner: AgentRunner = {
    async run(req, onChunk) {
      const prompt = req.prompt ?? req.stdin ?? req.argv.join(' ');
      let answer: string;
      if (prompt.includes('PLANNER_OUTPUT_JSON')) {
        // A supervised client returns its plan in its public response; no workspace writes.
        answer = JSON.stringify(dag);
      } else if (prompt.includes('WORKFLOW_PLAN_CHECK_JSON')) {
        answer = JSON.stringify({ summary: '已核对', findings: [] });
      } else if (req.nodeId === 'supervisor:read-only') {
        answer = JSON.stringify({ message: '继续按已批准的计划执行。' });
      } else if (req.nodeId === 'web') {
        for (const [name, content] of Object.entries(files)) await writeFile(join(req.cwd, name), content);
        answer = '签到页已完成';
      } else if (req.nodeId === 'review') {
        const source = await readFile(join(req.cwd, 'index.html'), 'utf8');
        answer = source.includes('新成员见面会') ? 'VERDICT: APPROVED' : 'VERDICT: CHANGES_REQUESTED';
      } else throw new Error('意外派发：' + req.nodeId);
      calls.push({ node: req.nodeId, model: req.model, agent: req.agentId });
      const output = JSON.stringify(req.agentId === 'opencode'
        ? { type: 'text', part: { type: 'text', text: answer } }
        : { type: 'item.completed', item: { type: 'agent_message', text: answer } });
      onChunk(output + '\n');
      return { ok: true, exitCode: 0, output };
    },
  };
  const { app, store } = await buildApp({ logPath: join(ctx.data, 'events.jsonl'), runner, logger: false });
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
  const create = () => post('/api/runs', {
    title, goal: '开发能独立运行的社团签到 Web 应用', workspaceRoot: project, plannerAgentId: 'codex',
    // Simulate an old delivery that predates the source gate for the runtime failure case.
    // Newly checked apps should have failed BEFORE this version could be published.
    requireApplication: scenario !== 'broken', reviewPlan: scenario !== 'docs',
    ...(scenario === 'ready' ? { modelGrants: grants, roleModels: { plan: 'qa-pm' } } : { implementAgentId: 'codex', reviewAgentId: 'codex' }),
    ...(scenario === 'docs' && { dag }),
  });
  async function publish() {
    const response = await create();
    expect(response.statusCode, response.body).toBe(201);
    const id: string = response.json().id;
    const url = '/api/runs/' + id;
    const detail = async () => {
      const view = (await app.inject(url)).json();
      if (view.status === 'failed' || view.planFailure) throw new Error(JSON.stringify(view));
      return view;
    };
    const draft = await until<{ revision: string; dag: { nodes: unknown[] } }>('规划草案', async () => {
      const plan = await app.inject(url + '/plan-review');
      if (plan.statusCode === 200) return plan.json();
      await detail();
    });
    const approved = await post(url + '/plan-review/approve', { revision: draft.revision });
    expect(approved.statusCode, approved.body).toBe(200);
    const pending = await until('实现、审查与待审批', async () => (await detail()).pendingApprovals[0]);
    const decision = await post(url + '/nodes/gate/approval', {
      expectedApprovalId: pending.id, actor: 'owner', decision: 'approve',
    });
    expect(decision.statusCode, decision.body).toBe(200);
    const acceptance = await until('等待用户确认最终交付', async () => {
      const state = (await app.inject(url + '/supervisor')).json();
      return state.awaitingConfirmation ? state : undefined;
    });
    expect((await detail()).status).not.toBe('completed');
    const confirmed = await post(url + '/supervisor/commands', { requestId: 'accept-preview', expectedGraphVersion: acceptance.graphVersion,
      command: { kind: 'confirm', deliveryVersion: acceptance.deliveryVersion } });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const finished = await until('集成版本', async () => {
      const run = await detail();
      return run.status === 'completed' ? run : undefined;
    });
    const delivery = finished.nodes.find((node: { id: string }) => node.id === 'ship').delivery;
    expect(delivery.archive.commit).toMatch(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
    expect(delivery.files.map((f: { path: string }) => f.path).sort()).toEqual(Object.keys(files).sort());
    const receipt = { revision: delivery.revision, commit: delivery.archive.commit, approved: true };
    return { id, url: url + '/app-runtime', receipt, draft };
  }
  return { app, store, calls, create, publish, post, project };
}
