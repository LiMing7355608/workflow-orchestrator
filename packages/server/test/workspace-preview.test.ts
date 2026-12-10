import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunFacts } from '@orchestrator/core';
import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { registerWorkspacePreviews } from '../src/workspace-preview.js';

test('serves only a pinned published static preview and closes its listener', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-preview-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const app = Fastify();
  try {
    const ref = 'refs/orchestrator/published/run-one/node-one/commit';
    const html = '<h1>Published HTML</h1><link rel="stylesheet" href="design.css">';
    git('init', '-q');
    git('config', 'user.name', 'Preview test');
    git('config', 'user.email', 'preview@example.test');
    await writeFile(join(root, 'design.css'), 'h1{color:#214583}');
    await writeFile(join(root, 'index.html'), html);
    await writeFile(join(root, 'main.js'), 'document.title="run";');
    await writeFile(join(root, '.env'), 'TOKEN=do-not-show');
    git('add', '.');
    git('commit', '-qm', 'preview');
    const version = git('rev-parse', 'HEAD');
    git('update-ref', ref, version);

    await writeFile(join(root, 'index.html'), 'Dirty working tree must not be read');
    await writeFile(join(root, 'design.css'), 'Dirty CSS must not be read');
    let facts = { type: 'implement', finishedAt: '2026-12-10T10:00:00Z', publishedCommit: version };
    registerWorkspacePreviews(app, () => ({ nodes: { 'node-one': facts } } as unknown as RunFacts), () => root);
    const open = (commit: string = version) => app.inject({
      method: 'POST', url: '/api/runs/run-one/nodes/node-one/preview', payload: { commit },
    });
    expect((await open('a'.repeat(40))).statusCode).toBe(409);
    const response = await open();
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const preview = response.json<{ html: string; commit: string; id: string; assetBase: string }>();
    expect(preview).toMatchObject({ html, commit: version });
    expect(preview.assetBase).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
    const fetchStyle = (path: string) => fetch(preview.assetBase + path, { headers: { 'Sec-Fetch-Dest': 'style' } });
    const style = await fetchStyle('design.css');
    expect(style.status).toBe(200);
    expect(style.headers.get('Content-Type')).toContain('text/css');
    expect(await style.text()).toBe('h1{color:#214583}');
    expect((await fetch(preview.assetBase + 'design.css')).status).toBe(404);
    for (const path of ['index.html', 'main.js', '.env', '../design.css', '%2E%2E/design.css']) {
      expect((await fetchStyle(path)).status).toBe(404);
    }
    const closed = await app.inject({ method: 'DELETE', url: '/api/workspace-previews/' + preview.id });
    expect(closed.statusCode).toBe(204);
    await expect(fetchStyle('design.css')).rejects.toThrow();

    git('rm', '-f', 'index.html');
    git('commit', '-qm', 'not an HTML candidate');
    const unsupported = git('rev-parse', 'HEAD');
    git('update-ref', ref, unsupported);
    const moved = await open();
    expect(moved.statusCode).toBe(422);
    expect(moved.json().message).toContain('版本发生变化');
    facts = { ...facts, publishedCommit: unsupported };
    const missing = await open(unsupported);
    expect(missing.statusCode).toBe(422);
    expect(missing.json().message).toContain('index.html');
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
