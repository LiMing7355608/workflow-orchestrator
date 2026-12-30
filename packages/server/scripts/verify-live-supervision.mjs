// Opt-in only. Runs installed OpenCode against a new throwaway Git project.
// The harness acts as the human operator exclusively in this fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const [flag, scenario, model] = process.argv.slice(2);
if (flag !== '--live' || !['plan', 'parallel', 'repair'].includes(scenario) || !model) {
  throw Error('Requires --live plan|parallel|repair provider/model. This calls the configured model and may cost money.');
}
const base = mkdtempSync(join(tmpdir(), 'workflow-live-'));
const root = join(base, 'project'), data = join(base, 'data');
console.log('Fixture', base);
mkdirSync(root);
mkdirSync(data);
Object.assign(process.env, {
  AGENT_TARGET_DIR: root, AGENT_WORKTREE_DIR: join(base, 'wt'), AGENT_ARTIFACT_DIR: join(base, 'artifacts'),
  AGENT_DATA_DIR: data, AGENT_RUNNER: 'real', AGENT_WORKSPACE: 'git',
});
const { buildApp } = await import('../src/app.ts');
const { DEFAULT_AGENT_PROFILES } = await import('@orchestrator/core');
const git = (...args) => execFileSync('git', args, { cwd:root, encoding:'utf8', windowsHide:true }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Workflow Fixture');
git('config', 'user.email', 'fixture@example.invalid');
git('config', 'commit.gpgsign', 'false');
git('config', 'core.autocrlf', 'false');
writeFileSync(join(root, 'README.md'), 'Temporary workflow fixture\n');
if (scenario === 'repair') {
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/config.txt'), 'port=8088\n');
}
git('add', '.');
git('commit', '-qm', 'baseline');
const baseline = git('rev-parse', 'HEAD');
const roles = { plan:model, implement:model, review:model };
const use = { agentId:'opencode', model };
const node = (id, type, title, dependsOn = []) => ({
  id, type, title, description:title, dependsOn, files:[], acceptance:[title], maxAttempts:3,
  ...(['implement', 'review'].includes(type) && { agentId:'opencode' }),
});

function fixture() {
  if (scenario === 'plan') return {
    goal:'交付单文件离线网页 index.html。标题 Counter，数字元素 id=count 初始 0，按钮 id=inc 每次点击数字加 1，按钮 id=reset 清零。全部内联，禁止外部依赖和联网，禁止运行 shell 脚本。只要一个实现节点且只声明 index.html，一个独立审查节点，必要的验收和最后合并节点。请勿增加其它文件或需求。',
    reviewPlan:true, modelGrants:{ implement:[use], review:[use] },
  };
  const repair = scenario === 'repair';
  const goal = repair
    ? '执行者只读 src/config.txt，端口为 8080 时生成 proof.txt。端口错误时不写任何文件，由主编排器在项目内直接修复 src/config.txt 后自动重跑。'
    : '并行生成 alpha.txt 和 beta.txt，由独立审查者核对两份文件。';
  const jobs = repair ? [{
    ...node('work', 'implement', '读取 src/config.txt 校验端口，仅在 port=8080 时生成 proof.txt'),
    description:'禁止修改配置。如果值为 port=8088，必须立即报告失败，且不能写任何文件，由上级处理。如果值为 port=8080，仅创建 proof.txt 内容为 port=8080。',
    files:['src/**','proof.txt'], deliverables:[{path:'proof.txt'}],
  }] : ['alpha','beta'].map(id => ({
    ...node(id, 'implement', '只创建 '+id+'.txt，内容为 '+id+'。不读取其它目录和任务。'),
    files:[id+'.txt'], deliverables:[{path:id+'.txt'}],
  }));
  const review = repair ? '只读核对 proof.txt 和 src/config.txt 都是 port=8080' : '只读核对 alpha.txt 和 beta.txt 内容分别为 alpha 和 beta';
  return { goal:goal+'禁止联网、安装依赖和其它改动。', reviewPlan:false, dag:{title:'验收', nodes:[
    ...jobs, node('review','review',review,jobs.map(n=>n.id)), node('gate','approval','验收',['review']),
    { ...node('merge','route','汇总文件',['gate']), action:'merge' },
  ]}};
}

const boot = () => buildApp({
  logPath:join(data,'events.jsonl'), logger:false,
  catalog:DEFAULT_AGENT_PROFILES.filter(p=>p.id==='opencode').map(p=>({...p, enabled:true})),
});
let ctx = await boot();
async function api(url, payload, expected) {
  const res = await ctx.app.inject({ url, method:payload?'POST':'GET', ...(payload && {payload}) });
  assert(expected ? res.statusCode === expected : res.statusCode < 300, url+' returned '+res.statusCode);
  return res;
}
try {
  const id = (await api('/api/runs', {
    title:'流程验证 '+scenario, workspaceRoot:root, plannerAgentId:'opencode', implementAgentId:'opencode',
    reviewAgentId:'opencode', roleModels:roles, requireDeliverables:true, supervisorEnabled:true, ...fixture(),
  })).json().id;
  const url = '/api/runs/'+id, state = () => ctx.store.snapshot.runs[id];
  console.log('Run', id);
  const bypass = await api(url+'/roles/engineering/messages', {text:'测试旁路'}, 409);
  assert.equal(bypass.json().error, 'pm_dialogue_only');
  const approvals = new Set();
  let cursor = 0, overlapping = false;
  const deadline = Date.now()+600_000;
  while (!state().completedAt && Date.now()<deadline) {
    const run = state();
    const events = ctx.store.eventsForRun(id);
    for (const e of events.slice(cursor)) {
      if (e.type === 'orchestrator.message' && /^主 Agent 暂不可用|^监督调度中断|^服务端结果：命令未应用/.test(e.text)) {
        throw Error('PM turn failed. See the fixture journal.');
      }
      if (!e.type.startsWith('agent.') && e.type !== 'orchestrator.message') console.log(e.at,e.type,e.nodeId??'',e.receipt?.kind??'');
    }
    cursor = events.length;
    assert(!run.pausedAt && !run.planFailure && !run.planningError, 'Planning failed or run paused');
    const view = (await api(url+'/supervisor')).json().oversight;
    if (view.activeNodeIds.includes('alpha') && view.activeNodeIds.includes('beta')) overlapping = true;
    if (run.planDraft && !run.frozenAt && !approvals.has(run.planDraft.revision)) {
      await api(url+'/plan-review/approve', {revision:run.planDraft.revision});
      approvals.add(run.planDraft.revision);
    }
    for (const a of (await api(url)).json().pendingApprovals ?? []) {
      assert(!a.reworkOnly && run.nodes[a.nodeId]?.type==='approval', 'Unexpected escalation, refusing automatic approval');
      if (approvals.has(a.id)) continue;
      await api(url+'/nodes/'+a.nodeId+'/approval', {decision:'approve', actor:'fixture operator', expectedApprovalId:a.id});
      approvals.add(a.id);
    }
    if (run.supervisor?.awaitingConfirmation && !approvals.has('final')) {
      await api(url+'/supervisor/commands', {requestId:'fixture-final', expectedGraphVersion:run.supervisor.graphVersion,
        command:{kind:'confirm', deliveryVersion:String(run.supervisor.deliveryVersion)}});
      approvals.add('final');
    }
    await wait(800);
  }
  const run = state(), events = ctx.store.eventsForRun(id);
  assert(run.completedAt && approvals.has('final'), 'No signed delivery within fixture budget');
  assert(events.some(e=>e.type==='review.verdict' && e.verdict==='approved'));
  const overview = (await api(url+'/supervisor')).json().oversight;
  assert(overview.completed && overview.projectEdit==='unavailable' && overview.integration?.archiveRecorded);
  const {revision,commit} = overview.integration;
  assert.equal(git('rev-parse','refs/heads/run/'+id),commit);
  const rev = '?revision='+encodeURIComponent(revision);
  const folder = (await api(url+'/local-delivery'+rev)).json().path;
  const local = path => readFileSync(join(folder,path),'utf8').replaceAll('\r\n','\n').trim();
  const verify = file => assert.equal(local(file),git('show',commit+':'+file));
  if (scenario==='plan') {
    assert(events.some(e=>e.type==='plan.checking'));
    verify('index.html');
    assert(local('index.html').includes('id="inc"') || local('index.html').includes("id='inc'"));
  } else if (scenario==='repair') {
    const commands = events.filter(e=>e.type==='supervisor.command' && e.receipt.actor==='pm' && e.receipt.kind==='rescue');
    assert.equal(commands.length,1);
    assert.equal(events.filter(e=>e.type==='node.started' && e.nodeId==='work').length,2);
    assert(events.some(e=>e.type==='node.failed' && e.nodeId==='work'));
    assert(events.some(e=>e.toolName==='edit_file' && e.toolPhase==='tool_completed' && e.requestId===commands[0].receipt.requestId));
    assert.equal(readFileSync(join(root,'src/config.txt'),'utf8').trim(),'port=8080');
    for (const path of ['src/config.txt','proof.txt']) { verify(path); assert.equal(local(path),'port=8080'); }
  } else {
    assert(overlapping);
    const sessions = ['alpha','beta','review'].map(n=>events.find(e=>e.type==='agent.session' && e.nodeId===n)?.sessionId);
    assert(sessions.every(Boolean) && new Set(sessions).size===3);
    for (const n of ['alpha','beta']) {
      assert.equal(git('diff','--name-only',baseline,run.nodes[n].publishedCommit),n+'.txt');
      verify(n+'.txt');
      assert.equal(local(n+'.txt'),n);
    }
  }
  await api(url+'/output?revision=obsolete', undefined, 409);
  const archive = (await api(url+'/output'+rev)).rawPayload;
  const digest = createHash('sha256').update(archive).digest('hex');
  assert.equal((await api(url+'/output-integrity'+rev)).json().status,'matched');
  const handoff = (await api(url+'/delivery-handoff'+rev)).json();
  assert.equal(handoff.schema,'workflow-delivery-handoff/v1');
  assert.equal(digest,run.nodes[overview.integration.nodeId].delivery.archive.digest);
  writeFileSync(join(base,'result.zip'), archive);
  await ctx.app.close();
  ctx = await boot();
  assert.equal(state().completedAt,run.completedAt);
  assert((await api(url+'/output'+rev)).rawPayload.equals(archive));
  const proof = {scenario, id, revision, commit, digest, bytes:archive.length, restarted:true, humanGates:'fixture operator'};
  writeFileSync(join(base,'proof.json'),JSON.stringify(proof,null,2));
  console.log('Passed',proof);
} finally {
  await ctx.app.close();
}
