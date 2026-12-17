import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildApp } from '@orchestrator/server';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestRoot, demo, until, type TestRoot } from './app-preview-fixture.js';

let isolation: TestRoot;
beforeEach(async () => { isolation = await createTestRoot(); });
afterEach(async () => { await isolation?.close(); });

it('工作台同源和本机客户端可读；另一端口网页及外站不可访问 API 或嵌入工作台', async () => {
  const webRoot = join(isolation.root, 'web');
  await mkdir(webRoot);
  await writeFile(join(webRoot, 'index.html'), '<!doctype html><title>验收工作台</title>');
  const { app } = await buildApp({ logPath: join(isolation.data, 'events.jsonl'), webRoot, logger: false });
  try {
    const host = '127.0.0.1:55011';
    const get = (headers: Record<string, string>) => app.inject({ url: '/api/health', headers: { host, ...headers } });
    expect((await get({})).statusCode).toBe(200);
    expect((await get({ origin: 'http://' + host, 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
    expect((await get({ origin: 'http://127.0.0.1:55012', 'sec-fetch-site': 'same-site' })).statusCode).toBe(403);
    expect((await get({ 'sec-fetch-site': 'same-site' })).statusCode).toBe(403);
    expect((await get({ origin: 'https://other.example', 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    for (const url of ['/', '/preview?runId=sample']) {
      const page = await app.inject({ url, headers: { host, accept: 'text/html' } });
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(page.headers['x-frame-options']).toBe('DENY');
    }
  } finally { await app.close(); }
});

it('要求可运行应用时，只有文稿的任务图不能交付，也不应发起模型调用', async () => {
  const { app, create, calls } = await demo(isolation, 'docs');
  try {
    const result = await create();
    expect(result.statusCode, result.body).toBe(422);
    expect(result.json().error).toBe('application_plan_incomplete');
    expect(calls).toEqual([]);
  } finally { await app.close(); }
});

it('PM 选择许可模型 → 审查及审批 → 读取嵌套项目归档 → 重启与停止', async () => {
  const { app, calls, publish, post, project } = await demo(isolation, 'ready');
  try {
    const { url, receipt, draft } = await publish();
    expect(draft.dag.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'web', modelSlot: 'I2' }),
      expect.objectContaining({ id: 'review', modelSlot: 'R1' }),
    ]));
    expect(calls[0]).toMatchObject({ agent: 'codex', model: 'qa-pm' });
    expect(calls.filter(x => x.node === 'web' || x.node === 'review')).toEqual([
      { node: 'web', agent: 'opencode', model: 'qa/qa-alt' },
      { node: 'review', agent: 'codex', model: 'qa-review' },
    ]);
    // The selected workspace still contains a namesake draft. Reading the
    // working tree instead of the verified integration must fail this test.
    await writeFile(join(project, 'index.html'), '未发布的本地草稿');
    const status = async () => {
      const result = await app.inject(url);
      expect(result.statusCode, result.body).toBe(200);
      return result.json();
    };
    const plan = await status();
    expect(plan).toMatchObject({ kind: 'static', state: 'idle', revision: receipt.revision, commit: receipt.commit });
    expect(plan.url).toBeUndefined();
    const start = await post(url + '/start', receipt);
    expect(start.statusCode, start.body).toBeGreaterThanOrEqual(200);
    expect(start.statusCode, start.body).toBeLessThan(300);
    const live = async () => until('本机预览', async () => {
      const s = await status();
      if (s.state === 'failed') throw new Error(s.error);
      return s.state === 'running' ? s : undefined;
    });
    const running = await live();
    expect(running.logs.length).toBeGreaterThan(0);
    expect(running.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
    expect(await (await fetch(running.url)).text()).toContain('新成员见面会');
    expect(await (await fetch(new URL('checkin.js', running.url))).text()).toContain('count.value');
    expect((await fetch(new URL('other.txt', running.url))).status).toBe(404);
    const restarted = await post(url + '/restart', { ...receipt, sessionId: running.sessionId });
    expect(restarted.statusCode, restarted.body).toBeLessThan(300);
    const next = await live();
    expect(next.sessionId).not.toEqual(running.sessionId);
    expect(await (await fetch(next.url)).text()).toContain('新成员见面会');
    const stopped = await post(url + '/stop', { sessionId: next.sessionId });
    expect(stopped.statusCode, stopped.body).toBeLessThan(300);
    await until('预览已停止', async () => (await status()).state === 'stopped' ? true : undefined);
    await expect(fetch(next.url)).rejects.toThrow();
  } finally { await app.close(); }
}, 90_000);

it('缺失本地脚本：启动失败可诊断，不显示就绪或自行发起修复', async () => {
  const { app, store, calls, publish, post } = await demo(isolation, 'broken');
  try {
    const { id, url, receipt } = await publish();
    const dispatched = [...calls];
    const start = await post(url + '/start', receipt);
    expect(start.statusCode, start.body).toBeLessThan(300);
    const failure = await until('显示预览失败', async () => {
      const result = (await app.inject(url)).json();
      if (result.state === 'running') throw new Error('未能识别缺失资源');
      return result.state === 'failed' ? result : undefined;
    });
    expect(failure.url).toBeUndefined();
    expect(failure.error).toBeTruthy();
    expect(failure.logs.length).toBeGreaterThan(0);
    const original = JSON.stringify(store.snapshot.runs[id]);
    const draft = await app.inject(url + '/repair-draft?sessionId=' + failure.sessionId);
    expect(draft.statusCode, draft.body).toBe(200);
    expect(draft.json()).toMatchObject({ runId: id, sessionId: failure.sessionId, commit: receipt.commit });
    const iterate = (expectedIterationCommit: string) => post('/api/runs', {
      title: '修复签到页', goal: draft.json().goal, iterateFrom: id, expectedIterationCommit,
    });
    expect((await iterate('0'.repeat(receipt.commit.length))).statusCode).toBe(409);
    expect(calls).toEqual(dispatched);
    const fixed = await iterate(receipt.commit);
    expect(fixed.statusCode, fixed.body).toBe(201);
    const child = fixed.json().id;
    expect(child).not.toBe(id);
    await until('修复任务图待确认', async () =>
      (await app.inject('/api/runs/' + child + '/plan-review')).statusCode === 200 ? true : undefined);
    expect(store.snapshot.runs[child]?.iteration).toMatchObject({ parentRunId: id, baseCommit: receipt.commit });
    expect(JSON.stringify(store.snapshot.runs[id])).toBe(original);
    expect(calls.slice(dispatched.length).some(x => x.node === 'web' || x.node === 'review')).toBe(false);
  } finally { await app.close(); }
}, 90_000);
