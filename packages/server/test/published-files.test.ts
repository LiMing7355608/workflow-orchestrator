import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { RunStore } from '../src/store.js';

const at = '2026-12-12T12:00:00Z';
const nodeId = 'front', runId = 'run-demo', revision = 'v-one';
const base = '/api/runs/' + runId + '/nodes/' + nodeId;
const ref = 'refs/orchestrator/published/' + runId + '/' + nodeId + '/commit';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBApWyYv8AAAAASUVORK5CYII=', 'base64');
const source = 'type Record = { token: string; }; export const label = "查看本次交付";';
const html = '<link rel="stylesheet" href="style.css"><details><summary>巡点</summary>草稿已保存</details>';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

async function project() {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'orch-published-files-')));
  cleanup.push(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, '巡点'), logPath = join(temp, 'logs', 'events.jsonl');
  await mkdir(join(root, 'src'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Preview test',
    '-c', 'user.email=preview@example.test', ...args], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q');
  const files = [
    { path: 'src/菜单 1.ts', data: source },
    { path: 'index.html', data: html },
    { path: 'style.css', data: 'details{color:blue}' },
    { path: 'logo.png', data: png },
    { path: 'icon.svg', data: '<svg></svg>' },
    { path: 'notes.txt', data: Buffer.of(0, 1) },
    { path: 'long.js', data: ' '.repeat(512 * 1024 + 1) },
    { path: '.env', data: 'fixture-only' },
    { path: 'private.json', data: '{"password":"fixture-only"}' },
    { path: 'unavailable.md', data: 'different size' },
    { path: 'example.zip', data: 'archive' },
    { path: 'secret.css', data: 'header{color:pink}' },
  ];
  for (const file of files) await writeFile(join(root, file.path), file.data);
  await writeFile(join(root, 'other.css'), 'body{color:red}');
  git('add', '-f', '.');
  git('commit', '-qm', 'fixture');
  const commit = git('rev-parse', 'HEAD');
  git('update-ref', ref, commit);
  await writeFile(join(root, 'src/菜单 1.ts'), 'later work must not be used');
  await writeFile(join(root, 'index.html'), 'later work');
  git('add', '-u'); git('commit', '-qm', 'later');
  await writeFile(join(root, 'style.css'), 'dirty local version');
  const store = await RunStore.open(logPath);
  await store.registerProjectRun(runId, root);
  await store.emit({ type: 'run.created', at, runId, run: {
    id: runId, workspaceRoot: root, goal: '离线巡检', title: '巡点', summary: '', specVersion: 'v1', stage: 'execute',
    createdAt: at, frozenAt: at, nodeOrder: [nodeId], nodes: { [nodeId]: {
      id: nodeId, title: '界面', description: '', type: 'implement', dependsOn: [], attempts: 1, maxAttempts: 2,
      finishedAt: at, publishedCommit: commit, files: files.map(f => f.path),
      deliverables: [...files.map(({ path }) => ({ path })), { path: 'old.md', kind: 'remove' }],
      delivery: { storage: 'project', revision, fileCount: files.length, removed: ['old.md'],
        files: files.map(({ path, data }) => ({ path, bytes: path === 'unavailable.md' ? 1 : Buffer.byteLength(data) })) },
    } },
  } });
  const { app, store: replay } = await buildApp({ logPath, logger: false });
  cleanup.push(() => app.close());
  const query = '?expectedCommit=' + commit + '&expectedRevision=' + revision;
  const manifest = base + '/published-files' + query;
  const content = (path: string) => app.inject(base + '/published-files/content' + query + '&path=' + encodeURIComponent(path));
  const preview = (selected: string) => app.inject({ url: base + '/preview', method: 'POST', payload: { commit, revision: selected } });
  return { app, replay, root, git, commit, manifest, content, preview };
}

test('reads the exact published delivery after journal reload, never HEAD, working files or unlisted project files', async () => {
  const { app, replay, root, commit, manifest, content } = await project();
  const before = replay.history.length;
  const response = await app.inject(manifest);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.json()).toMatchObject({
    runId, nodeId, commit, revision, runner: 'mock', previewable: true, removed: ['old.md'], fileCount: 12,
    files: expect.arrayContaining([
      { path: '.env', bytes: 12, kind: 'restricted' },
      { path: 'unavailable.md', bytes: 1, kind: 'unavailable' },
      { path: 'long.js', bytes: 524289, kind: 'large' },
      { path: 'example.zip', bytes: 7, kind: 'binary' },
      { path: 'logo.png', bytes: png.length, kind: 'image' },
    ]),
  });
  expect(response.body).not.toContain('other.css');
  expect(response.body).not.toContain(root);
  const file = await content('src/菜单 1.ts');
  expect(file.statusCode, file.body).toBe(200);
  expect(file.headers['cache-control']).toBe('no-store');
  expect(file.json()).toEqual({ runId, nodeId, commit, revision, path: 'src/菜单 1.ts', kind: 'text', text: source, bytes: Buffer.byteLength(source) });
  expect((await content('icon.svg')).json()).toMatchObject({ kind: 'text', text: '<svg></svg>' });
  expect((await content('logo.png')).json().dataUrl).toBe('data:image/png;base64,' + png.toString('base64'));
  expect((await content('other.css')).statusCode).toBe(409);
  expect((await content('old.md')).statusCode).toBe(409);
  expect(replay.history.length).toBe(before);
  const mounted = vi.spyOn(replay, 'projectWorkspace').mockReturnValueOnce(root).mockReturnValueOnce(undefined);
  try {
    const disconnected = await content('src/菜单 1.ts');
    expect(disconnected.statusCode).toBe(409);
    expect(disconnected.body).not.toContain(source);
  } finally { mounted.mockRestore(); }
}, 30_000);

test('distinguishes stale, unsupported and unavailable files without returning content or local errors', async () => {
  const { app, git, root, commit, manifest, content, preview } = await project();
  expect((await app.inject(base + '/published-files')).statusCode).toBe(400);
  expect((await app.inject(manifest.replace(revision, 'v-two'))).statusCode).toBe(409);
  expect((await app.inject(manifest.replace(commit, 'a'.repeat(40)))).statusCode).toBe(409);
  expect((await preview('v-two')).statusCode).toBe(409);
  for (const path of ['.env', 'secret.css', 'private.json', 'long.js', 'notes.txt', 'unavailable.md', 'example.zip']) {
    const result = await content(path);
    expect(result.statusCode, path).toBe(422);
    expect(result.body).not.toContain('fixture-only');
    expect(Object.keys(result.json())).toEqual(['message']);
  }
  git('update-ref', ref, git('rev-parse', 'HEAD'));
  const moved = await content('src/菜单 1.ts');
  expect(moved.statusCode).toBe(409);
  expect(moved.body).not.toContain(root);
  expect((await preview(revision)).statusCode).toBe(409);
}, 30_000);

test('preview serves only the selected task’s published assets and returns a disposable lease bound to the same revision', async () => {
  const { app, preview, commit } = await project();
  const response = await preview(revision);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toMatchObject({ commit, revision, html });
  const { assetBase, id } = response.json();
  const style = (name: string) => fetch(assetBase + name, { headers: { 'Sec-Fetch-Dest': 'style' } });
  expect(await (await style('style.css')).text()).toBe('details{color:blue}');
  expect((await style('other.css')).status).toBe(404);
  expect((await style('secret.css')).status).toBe(404);
  expect((await app.inject({ method: 'DELETE', url: '/api/workspace-previews/' + id })).statusCode).toBe(204);
  await expect(style('style.css')).rejects.toThrow();
}, 30_000);
