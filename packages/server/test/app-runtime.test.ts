import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import Fastify from 'fastify';
import { afterEach, expect, it } from 'vitest';
import { registerAppRuntime } from '../src/app-runtime.js';
import { detectRuntime } from '../src/app-runtime-plan.js';
import { safeLog, type RuntimeStatus } from '../src/app-runtime-session.js';
import { writeProjectZip } from '../src/project-zip.js';
import { projectRunPath } from '../src/project-files.js';
import type { RunStore } from '../src/store.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const id = 'runtime-smoke';
const route = '/api/runs/' + id + '/app-runtime';
const commit = 'a'.repeat(40);
const assets = { 'index.html': '<main>OK</main><script type="module" src="./counter.js"></script>',
  'counter.js': 'document.querySelector("main").textContent = String(7 + 8);', 'backend/private.json': '{}' };

async function fixture(files: Record<string, string>) {
  const app = Fastify();
  const root = await mkdtemp(join(tmpdir(), 'runtime-test-'));
  cleanups.push(async () => { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 4 }); });
  const revision = randomUUID();
  const src = join(root, 'snapshot');
  for (const [name, data] of Object.entries(files)) {
    await mkdir(dirname(join(src, name)), { recursive: true });
    await writeFile(join(src, name), data);
  }
  const zip = await projectRunPath(root, id, 'output', revision + '.zip');
  await mkdir(dirname(zip), { recursive: true });
  const archive = { ...await writeProjectZip(src, zip), commit };
  const merge = {
    id: 'integrate', action: 'merge', finishedAt: new Date().toISOString(), mergedBranch: 'release',
    mergeReceipt: { commit }, delivery: { revision, archive },
  };
  const store = {
    snapshot: { runs: { [id]: { id, nodes: { integrate: merge } } } },
    projectWorkspace: () => root, wasDeleted: () => false, isUnavailable: () => false, recoveryIssue: () => undefined,
  } as unknown as RunStore;
  const { isRuntimeActive } = registerAppRuntime(app, store);
  const approval = { revision, commit, approved: true };
  const op = (action: string, payload: object = approval) => app.inject({ method: 'POST', url: route + '/' + action, payload });
  async function status(): Promise<RuntimeStatus> {
    const response = await app.inject(route);
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  }
  async function ready(timeout = 5000) {
    const end = Date.now() + timeout;
    let result = await status();
    while (['starting', 'stopping'].includes(result.state) && Date.now() < end) {
      await delay(timeout > 5000 ? 250 : 30); result = await status();
    }
    return result;
  }
  return { app, zip, src, merge, approval, op, ready, status, active: () => isRuntimeActive(id) };
}

it('serves the reviewed archive on loopback, scopes controls to session, and shuts down', async () => {
  const { app, src, approval, op, status, ready, active } = await fixture(assets);
  expect(await status()).toMatchObject({ state: 'idle', kind: 'static', blockers: [] });
  expect(active()).toBe(false);
  await writeFile(join(src, 'index.html'), 'mutable');
  expect((await op('start')).statusCode).toBe(202);
  expect((await op('start')).statusCode).toBe(409);
  const first = await ready();
  expect(first, JSON.stringify(first)).toMatchObject({ state: 'running' });
  expect(active()).toBe(true);
  expect(first.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  const response = await fetch(first.url!);
  expect(response.headers.get('content-security-policy')).toContain("worker-src 'none'");
  expect(await response.text()).toBe(assets['index.html']);
  expect(await (await fetch(first.url + 'counter.js')).text()).toBe(assets['counter.js']);
  expect((await fetch(first.url + 'backend/private.json')).status).toBe(404);
  expect((await fetch(first.url!, { headers: { Origin: 'http://other.example' } })).status).toBe(403);
  expect((await op('restart', { ...approval, sessionId: randomUUID() })).statusCode).toBe(409);
  expect((await op('restart', { ...approval, sessionId: first.sessionId })).statusCode).toBe(202);
  const second = await ready();
  expect(second.sessionId).not.toBe(first.sessionId);
  expect((await op('stop', { sessionId: first.sessionId })).statusCode).toBe(409);
  expect((await op('stop', { sessionId: second.sessionId })).json().state).toBe('stopped');
  expect(active()).toBe(false);
  await expect(fetch(second.url!)).rejects.toThrow();
  await op('start');
  const third = await ready();
  await app.close();
  await expect(fetch(third.url!)).rejects.toThrow();
});

it('does not treat an explicitly declared root Python backend as a ready static preview', async () => {
  const { op, status } = await fixture({ ...assets, 'main.py': 'from flask import Flask\napp = Flask(__name__)',
    'requirements.txt': 'Flask==3.1.0' });
  expect((await status()).blockers.join(' ')).toContain('后台入口');
  expect((await op('start')).statusCode).toBe(422);
});

it('keeps a static project with independent Python helper scripts runnable', async () => {
  const { status, op, ready } = await fixture({ ...assets, 'main.py': 'print("build helper")',
    'requirements.txt': 'packaging==25.0' });
  expect((await status()).blockers).toEqual([]);
  expect((await op('start')).statusCode).toBe(202);
  expect((await ready()).state).toBe('running');
});


it('rejects foreign browser calls, arbitrary inputs, stale selections and changed archives', async () => {
  const { app, op, status, approval, zip, active } = await fixture(assets);
  for (const headers of [{ host: 'other.example' }, { origin: 'http://127.0.0.1:41999' }, { 'sec-fetch-site': 'same-site' }]) {
    expect((await app.inject({ url: route, headers })).statusCode).toBe(403);
  }
  expect((await op('start', { ...approval, approved: false })).statusCode).toBe(400);
  expect((await op('start', { ...approval, command: 'other' })).statusCode).toBe(400);
  expect((await op('start', { ...approval, revision: randomUUID() })).statusCode).toBe(409);
  expect((await status()).state).toBe('idle');
  const changed = await readFile(zip); changed[100] = 17;
  await writeFile(zip, changed);
  expect((await op('start')).statusCode).toBe(409);
  expect(active()).toBe(false);
});

it.each([
  assets['index.html'],
  '<script type=module src=counter.js></script>',
  '<script data-example="src=ignored.js" src=/counter.js?check=1></script>',
])('reports missing scripts without exposing raw failure output or reusing another session (%s)', async (page) => {
  const { app, op, ready, merge } = await fixture({ 'index.html': page });
  expect((await op('start')).statusCode).toBe(202);
  const result = await ready();
  expect(result.state).toBe('failed');
  expect(result.error).toContain('脚本缺失');
  const draft = route + '/repair-draft?sessionId=' + result.sessionId;
  expect((await app.inject(draft)).json().goal).toContain('检查页面');
  expect((await app.inject(draft + '&text=unsafe')).statusCode).toBe(409);
  merge.delivery.revision = randomUUID();
  expect((await app.inject(draft)).statusCode).toBe(409);
  expect(safeLog('Authorization: Bearer not-for-logs')).not.toContain('not-for-logs');
  expect(safeLog('Error: D:\\project\\private\\main.ts')).not.toContain('private');
  expect(safeLog('x'.repeat(1000))).toHaveLength(400);
});

it.each([
  { entry: 'backend/app.py', source: 'from flask import Flask\napp = Flask(__name__)', cause: '后台入口' },
  { entry: 'backend/package.json', source: '{"scripts":{"start":"node server.js"}}', cause: '后台入口' },
  { entry: 'frontend/index.html', source: '  ', cause: 'index.html' },
  { entry: 'frontend/package.json', source: '{"dependencies":{"vite":"^6"}}', cause: 'index.html' },
])('does not start a partial preview when $entry is unusable alongside a root page', async ({ entry, source, cause }) => {
  const { op, status, active } = await fixture({ ...assets, [entry]: source });
  expect((await status()).blockers.join(' ')).toContain(cause);
  expect((await op('start')).statusCode).toBe(422);
  expect(active()).toBe(false);
});

it('supports only recognized profiles and never installs arbitrary dependencies from a manifest', async () => {
  const plan = async (files: Record<string, string>) => (await detectRuntime(new Map(
    Object.entries(files).map(([key, value]) => [key, Buffer.from(value)])))).plan;
  expect((await plan({ 'README.md': '文档' })).kind).toBe('unsupported');
  const vite = { 'frontend/index.html': '<main/>', 'frontend/package.json': '{"devDependencies":{"vite":"^6"}}' };
  const fastapi = { 'backend/app/main.py': 'from fastapi import FastAPI\napp = FastAPI()\n' };
  expect((await plan(fastapi)).kind).toBe('fastapi');
  const app = { 'backend/app.py': fastapi['backend/app/main.py'] };
  expect((await plan({ ...assets, ...app })).kind).toBe('fullstack');
  expect((await plan({ ...app, 'frontend/index.html': '  ' })).blockers.join(' ')).toContain('frontend/index.html');
  expect((await plan({ ...assets, 'main.py': app['backend/app.py'], 'backend/app.py': '' })).blockers.join(' ')).toContain('后台入口');
  expect((await plan({ ...fastapi, ...vite })).kind).toBe('fullstack');
  expect((await plan(vite)).blockers.join(' ')).toContain('锁文件');
  expect((await plan({ ...vite, 'frontend/package-lock.json':
    '{"lockfileVersion":3,"packages":{"node_modules/vite":{"resolved":"file:../x"}}}' })).blockers.join(' ')).toContain('官方源');
  expect((await plan({ ...fastapi, 'backend/requirements.txt': '-r ../lost.txt' })).blockers.join(' ')).toContain('PyPI');
}, 30_000); // Several separate profiles probe real host tools; keep the per-tool timeout unchanged.

// Opt in locally to downloading public dependencies for this fixed, synthetic example.
// Never execute an existing user delivery or install packages into the workbench.
it.skipIf(process.env.RUN_APP_RUNTIME_SMOKE !== '1')('installs a Vite + FastAPI app, builds, serves and stops it', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'runtime-lock-'));
  cleanups.push(() => rm(temp, { recursive: true, force: true, maxRetries: 3 }));
  const pkg = '{"private":true,"devDependencies":{"vite":"6.4.6"}}';
  const html = '<!doctype html><main>Demo</main><script type="module" src="./index.js"></script>';
  await writeFile(join(temp, 'package.json'), pkg);
  const { vite } = await detectRuntime(new Map([['index.html', Buffer.from(html)], ['package.json', Buffer.from(pkg)]]));
  expect(vite?.npm).toBeTruthy();
  await promisify(execFile)(vite!.node, [vite!.npm, 'install', '--package-lock-only', '--ignore-scripts',
    '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/', '--fetch-retries=1'], {
    cwd: temp, windowsHide: true, timeout: 90_000,
    env: { SystemRoot: process.env.SystemRoot, PATH: dirname(vite!.node), HOME: temp, USERPROFILE: temp,
      TEMP: temp, TMP: temp, npm_config_cache: join(temp, 'npm-cache') },
  });
  const { ready, op, status, active } = await fixture({
    'frontend/package.json': pkg, 'frontend/package-lock.json': await readFile(join(temp, 'package-lock.json'), 'utf8'),
    'frontend/index.html': html, 'frontend/index.js': 'fetch("/api/check").then(r=>r.json()).then(x=>document.querySelector("main").textContent=x.answer)',
    'backend/main.py': 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/api/check")\ndef check(): return {"answer": 42}\n',
    'backend/requirements.txt': 'fastapi\nuvicorn',
  });
  const plan = await status();
  expect(plan.blockers, JSON.stringify(plan)).toEqual([]);
  expect((await op('start')).statusCode).toBe(202);
  const result = await ready(240_000);
  expect(result.state, JSON.stringify(result)).toBe('running');
  expect(await (await fetch(result.url + 'api/check')).json()).toEqual({ answer: 42 });
  expect(await (await fetch(result.url!)).text()).toContain('assets/');
  expect((await op('stop', { sessionId: result.sessionId })).json().state).toBe('stopped');
  expect(active()).toBe(false);
  await expect(fetch(result.url!)).rejects.toThrow();
}, 360_000);
