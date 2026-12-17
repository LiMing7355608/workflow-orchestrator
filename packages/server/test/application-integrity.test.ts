import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suggestsApplication, type AgentRunner } from '@orchestrator/core';
import { parseDag } from '@orchestrator/planner';
import { afterEach, expect, it, vi } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';
import { inspectApplication } from '../src/application-integrity.js';
import { saveIntegratedDelivery } from '../src/deliveries.js';
import { preflightPlan } from '../src/plan-preflight.js';
import { initializeOutputName, projectOutputPath } from '../src/project-files.js';

const dirs: string[] = [];
let ctx: AppContext | undefined;
const wait = { timeout: 25000, interval: 120 };
async function temp() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wf-app-source-')));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
  vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 })));
});

const git = (root: string, ...args: string[]) => execFileSync('git',
  ['-C', root, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', ...args],
  { encoding: 'utf8', windowsHide: true }).trim();

function plan(path: string) {
  return { title: '课程预览', nodes: [
    { id: 'create', type: 'implement', title: '实现', files: [path], deliverables: [{path}], acceptance: ['核对入口'], agentId: 'codex' },
    { id: 'approval', type: 'approval', title: '人工验收', executor: 'owner', dependsOn: ['create'] },
    { id: 'merge', type: 'route', title: '集成', action: 'merge', dependsOn: ['approval'] },
  ] };
}

async function service(runner?: AgentRunner) {
  const dir = await temp();
  const logPath = join(dir, 'events.jsonl');
  const workspaceRoot = join(dir, 'project');
  await mkdir(workspaceRoot);
  git(workspaceRoot, 'init', '-q');
  await writeFile(join(workspaceRoot, 'README.md'), '# Initial');
  git(workspaceRoot, 'add', 'README.md');
  git(workspaceRoot, 'commit', '-qm', 'base');
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'git');
  vi.stubEnv('AGENT_WORKTREE_DIR', undefined);
  const boot = () => buildApp({ logPath, runner, logger: false });
  ctx = await boot();
  return {
    workspaceRoot, boot,
    post: (url: string, payload: object) => ctx!.app.inject({ method: 'POST', url, payload }),
    view: async (url: string) => (await ctx!.app.inject(url)).json(),
  };
}

it('suggests a check for application builds without turning documentation into code projects', () => {
  for (const goal of ['开发一个课程表应用', '交付可运行的前后端', '帮我做一个天气网站', 'build a working web app']) {
    expect(suggestsApplication(goal), goal).toBe(true);
  }
  for (const goal of ['只生成开发应用的技术报告', '调研某应用的功能', '编写软件使用手册', '设计一份 APP 的开发方案',
    '请只交付文档，不需要代码。开发一个课程表应用', 'Write documentation on how to build a mobile app']) {
    expect(suggestsApplication(goal), goal).toBe(false);
  }
});

it('preflight checks the entry on each integration chain, not another branch or deleted file', () => {
  const dag = parseDag({ title: '课程', nodes: [
    ...plan('backend/main.py').nodes,
    { id: 'docs', type: 'implement', title: '说明', files: ['docs/index.html','index.html'],
      deliverables: [{path: 'docs/index.html'}, {path:'index.html',kind:'remove'}], agentId:'codex', acceptance:['说明'] },
    { id:'archive', type:'route', action:'merge', title:'交付', dependsOn:['docs'] },
  ] });
  expect(preflightPlan(dag, { applicationGate: 'source-entry-v1' }).issues).toContainEqual(
    expect.objectContaining({ code:'missing_application_entry', severity:'block', nodeIds:['archive'] }));
  expect(preflightPlan(dag, {}).issues.some(issue => issue.code === 'missing_application_entry')).toBe(false);
});

it('does not mistake placeholder files, unchanged old apps or a missing local script for delivered source', async () => {
  const root = await temp();
  const commit = 'b'.repeat(40);
  const check = (paths: string[], changed = paths) => inspectApplication(root, paths.map(path => ({path})), new Set(changed), commit, 'v1');
  for (const [name, source] of [['main.py','# print("not code")\npass'], ['main.ts','/* TODO example() */'],
    ['index.html', '<h1>文档</h1>'], ['index.html', '<button>x</button><script src="./missing.js"></script>'],
    ['index.html','<script src="../outside.js"></script>'], ['index.html', '<!-- <button>empty</button> -->']] as const) {
    await writeFile(join(root, name), source);
    await expect(check([name])).rejects.toThrow('应用交付未通过');
  }
  await writeFile(join(root, 'index.html'), '<button>旧应用</button>');
  await expect(check(['index.html','README.md'], ['README.md'])).rejects.toThrow('应用交付未通过');
  await writeFile(join(root, 'package.json'), '{"dependencies":{"vite":"6.1.0"}}');
  const repair = (isIteration: boolean) => inspectApplication(root, [{path:'index.html'}, {path:'package.json'}], new Set(['package.json']), commit, 'v2', isIteration);
  await expect(repair(false)).rejects.toThrow('应用交付未通过');
  expect(await repair(true)).toMatchObject({ entry:'index.html', behavior:'not-executed' });
  await writeFile(join(root, 'main.py'), 'from fastapi import FastAPI\napp = FastAPI()\n');
  expect(await check(['main.py'])).toMatchObject({ entry:'main.py', behavior:'not-executed', commit });
  await mkdir(join(root, 'frontend', 'src'), {recursive:true});
  await writeFile(join(root, 'frontend', 'index.html'), '<div id="root"></div><script type="module" src="/src/main.tsx"></script>');
  await writeFile(join(root, 'frontend', 'src', 'main.tsx'), 'createRoot(document.getElementById("root")).render(<App/>);');
  expect(await check(['frontend/index.html', 'frontend/src/main.tsx'], ['frontend/src/main.tsx'])).toMatchObject({ entry:'frontend/index.html' });
});

it('inspects only the committed nested output before launcher generation and binds the exact receipt', async () => {
  const repository = await temp();
  const root = join(repository, '子项目');
  await mkdir(root);
  git(repository, 'init', '-q');
  await writeFile(join(repository, 'main.py'), 'print("unrelated")');
  await writeFile(join(root, 'index.html'), '<button>unrelated</button>');
  git(repository, 'add', '.');
  git(repository, 'commit', '-qm', 'base');
  git(repository, 'update-ref', 'refs/orchestrator/run-base/run-nested', 'HEAD');
  await writeFile(join(repository, 'index.html'), '<!-- TODO -->');
  git(repository, 'add', 'index.html');
  git(repository, 'commit', '-qm', 'invalid');
  const bad = git(repository, 'rev-parse', 'HEAD');
  await initializeOutputName(root, 'run-nested', '课程');
  const output = (commit:string) => saveIntegratedDelivery(root, 'run-nested', commit, [{path:'index.html'}],
    undefined, '示例', 1, 'source-entry-v1');
  const html = '<button onclick="this.textContent=1">开始</button>';
  await writeFile(join(repository, 'index.html'), html);
  await expect(output(bad)).rejects.toThrow('应用交付未通过');
  git(repository, 'add', 'index.html');
  git(repository, 'commit', '-qm', 'valid');
  const commit = git(repository, 'rev-parse', 'HEAD');
  const saved = await output(commit);
  expect(saved.files.map(file => file.path)).toEqual(['index.html']);
  expect(saved.application).toEqual({rule:'source-entry-v1', entry:'index.html', commit,
    revision:saved.revision, entrySha256:createHash('sha256').update(html).digest('hex'), behavior:'not-executed'});
  expect(saved.archive?.commit).toBe(commit);
}, 30000);

it('HTTP + Git rejects documentation plans and a placeholder after actual approval; never publishes a completed app', async () => {
  const {workspaceRoot, post, view} = await service({
    async run(request) {
      await writeFile(join(request.cwd, 'index.html'), '<!-- TODO -->');
      return {ok:true, exitCode:0, output:'done'};
    },
  });
  const body = { title:'课程', goal:'开发一个前端应用', workspaceRoot };
  const docs = await post('/api/runs', {...body, dag:plan('notes.md')});
  expect(docs.statusCode, docs.body).toBe(422);
  expect(docs.json().error).toBe('application_plan_incomplete');
  const created = await post('/api/runs', {...body, requireApplication:true, dag:plan('index.html')});
  expect(created.statusCode,created.body).toBe(201);
  const id = created.json().id, url = '/api/runs/' + id;
  await vi.waitFor(async () => expect((await view(url)).pendingApprovals?.length).toBe(1), wait);
  const approve = await post(url + '/nodes/approval/approval', {
    decision:'approve', expectedApprovalId:(await view(url)).pendingApprovals[0].id,
  });
  expect(approve.statusCode,approve.body).toBe(200);
  await vi.waitFor(async () => expect(ctx!.store.snapshot.runs[id]?.nodes.merge?.failureReason).toContain('应用交付未通过'), wait);
  const run = await view(url);
  expect(run.status).not.toBe('completed');
  expect(ctx!.store.snapshot.runs[id]?.nodes.merge?.delivery).toBeUndefined();
  expect(ctx!.store.eventsForRun(id).some(event => event.type === 'run.completed')).toBe(false);
}, 60000);

it('HTTP + Git mock course demo delivers interactive source; replay and iteration retain the gate', async () => {
  const {workspaceRoot, boot, post, view} = await service();
  const body = {title:'课程', goal:'开发一个小应用', workspaceRoot, requireApplication:true, reviewPlan:false};
  const created = await post('/api/runs', body);
  expect(created.statusCode, created.body).toBe(201);
  const id = created.json().id, url = '/api/runs/' + id;
  await vi.waitFor(async () => expect((await view(url)).planDraft?.revision).toBeTruthy(), wait);
  const draft = await view(url + '/plan-review');
  expect(draft.preflight.issues).not.toContainEqual(expect.objectContaining({ severity: 'block' }));
  expect(draft.dag.nodes[0].id).toBe('impl-replay-app');
  const unlock = await post(url + '/plan-review/approve', {revision: draft.revision});
  expect(unlock.statusCode, unlock.body).toBe(200);
  await vi.waitFor(async () => expect((await view(url)).pendingApprovals?.length).toBe(1), wait);
  const approve = await post(url + '/nodes/approval/approval', {
    decision:'approve', expectedApprovalId:(await view(url)).pendingApprovals[0].id,
  });
  expect(approve.statusCode, approve.body).toBe(200);
  await vi.waitFor(async () => expect((await view(url)).status).toBe('completed'), wait);
  const saved = ctx!.store.snapshot.runs[id]!.nodes.merge!.delivery!;
  expect(saved.application).toMatchObject({ entry:'index.html', revision:saved.revision, commit:saved.archive!.commit });
  const html = await readFile(join(await projectOutputPath(workspaceRoot,id,'result',saved.revision),'index.html'),'utf8');
  expect(html).toContain('回放模式 · 固定示例');
  expect(html).toContain('重新彩排');
  await ctx!.app.close();
  ctx = await boot();
  expect((await view(url)).applicationGate).toBe('source-entry-v1');
  expect(ctx.store.snapshot.runs[id]!.nodes.merge!.delivery!.application).toEqual(saved.application);
  const child = await post('/api/runs',{iterateFrom:id, title:'迭代', goal:'优化既有功能', requireApplication:false});
  expect(child.statusCode,child.body).toBe(201);
  expect(child.json().applicationGate).toBe('source-entry-v1');
  await vi.waitFor(async () => expect((await view('/api/runs/' + child.json().id)).planDraft?.revision).toBeTruthy(), wait);
}, 90000);
