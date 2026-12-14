import { renderToStaticMarkup } from 'react-dom/server';
import { Route, Routes, StaticRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliveryLink, nodeWorkbenchLink } from '../src/lib/delivery-library';
import { readArtifact, readArtifactPin, readManifest, type ArtifactManifest } from '../src/lib/artifact-workbench';
import { PreviewVersionError, startWorkspacePreview } from '../src/lib/workspace-preview-api';
import { ArtifactWorkbenchPage, ArtifactWorkspace } from '../src/pages/ArtifactWorkbenchPage';
import { ArtifactReader, ArtifactSource } from '../src/pages/ArtifactContent';
import { RunPlanPanel } from '../src/components/run/PlanReviewPanel';
import { getRunDetail } from '../src/data/run-detail';
import type { WorkflowRunDetail } from '../src/types/workflow';

const pin = { runId: 'inspection', nodeId: 'photos', commit: 'a'.repeat(40), revision: 'delivery-7' };
const file = { path: 'src/照片 处理 & 上传.ts', bytes: 10, kind: 'text' } as const;
const image = { path: 'photo.png', bytes: 3, kind: 'image' } as const;
const restricted = { path: '.env', bytes: 10, kind: 'restricted' } as const;
const manifest: ArtifactManifest = {
  ...pin, runTitle: '巡点', nodeTitle: '离线预览', evidence: 'passed', at: '2026-12-09T05:00:00.000Z',
  fileCount: 4, removedCount: 1, runner: 'real', removed: ['old.md'], previewable: true,
  files: [file, image, restricted, { path: 'index.html', bytes: 12, kind: 'text' }],
};
const path = deliveryLink(pin, 'workbench');
const render = (item: ArtifactManifest) => renderToStaticMarkup(
  <StaticRouter location={path}><ArtifactWorkspace item={item} onStale={vi.fn()} /></StaticRouter>);
const renderPage = (location: string) => renderToStaticMarkup(<StaticRouter location={location}>
  <Routes><Route path="/deliveries/:runId/:nodeId" element={<ArtifactWorkbenchPage />} /></Routes>
</StaticRouter>);

function respond(value: unknown, status = 200) {
  const fetch = vi.fn(async () => Response.json(value, { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('成果工作台入口与阅读', () => {
  it('offers the same pinned workspace from the live plan review, never from its demo', () => {
    const sample = getRunDetail('run-collab-core')!;
    const node = sample.nodes.find(n => n.type === 'implement')!;
    const run = { ...sample, id: pin.runId, nodes: [{
      ...node, id: pin.nodeId, status: 'completed', finishedAt: manifest.at, publishedCommit: pin.commit,
      dependsOn: [], delivery: { revision: pin.revision, fileCount: 1, files: [manifest.files[3]], removed: [] },
    }] } as WorkflowRunDetail;
    const plan = (live: boolean) => renderToStaticMarkup(<StaticRouter location={'/runs/' + pin.runId}>
      <RunPlanPanel run={run} live={live} onSelectNode={vi.fn()} />
    </StaticRouter>);
    expect(plan(true)).toContain(path.replaceAll('&', '&amp;'));
    expect(plan(false)).not.toContain('打开成果工作台');
  });
  it('binds run, task, commit and revision, never falling through to an unpinned delivery', () => {
    const { pathname, searchParams } = new URL(path, 'http://localhost');
    expect(pathname).toBe('/deliveries/inspection/photos');
    expect(readArtifactPin('inspection', 'photos', searchParams)).toEqual(pin);
    expect(readArtifactPin('inspection', '..', searchParams)).toBeNull();
    expect(renderPage(path)).toContain('正在核对交付清单');
    expect(renderPage(path + '&demo=0&demo=1')).toContain('示例回放不读取本机交付文件');
    expect(renderPage(path + '&expectedRevision=delivery-8')).toContain('交付链接不完整');
    expect(renderPage(pathname)).toContain('交付链接不完整');
    const run = { id: pin.runId, nodes: [{ id: pin.nodeId, type: 'implement', status: 'completed',
      publishedCommit: pin.commit, finishedAt: manifest.at, delivery: { revision: pin.revision } }] } as WorkflowRunDetail;
    expect(nodeWorkbenchLink(run, run.nodes[0]!)).toBe(path);
    run.nodes[0]!.failureReason = '未提交';
    expect(nodeWorkbenchLink(run, run.nodes[0]!)).toBeUndefined();
  });

  it('lists published and removed paths, no file fetched or preview mounted until clicked', () => {
    const fetch = respond({});
    const html = render(manifest);
    expect(html).toContain('data-artifact-path="index.html"');
    expect(html).toContain('本版已删除');
    expect(html).toContain('old.md');
    expect(html).not.toContain('data-artifact-path="old.md"');
    expect(html).toContain('运行静态预览');
    expect(html).toContain('不运行脚本或后端，不等于验收通过');
    expect(html).toContain(deliveryLink(pin, 'review').replaceAll('&', '&amp;'));
    expect(html).not.toMatch(/<iframe|<img|已批准|data-artifact-source/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps mock, unsupported, restricted and deletion-only deliveries explicit', () => {
    const html = render({ ...manifest, previewable: false, runner: 'mock' });
    expect(html).toContain('回放模式');
    expect(html).toContain('没有可预览');
    expect(html).not.toContain('运行静态预览');
    expect(render({ ...manifest, files: [], fileCount: 0, previewable: false })).toContain('只删除了文件');
    expect(renderToStaticMarkup(<ArtifactReader pin={pin} file={restricted} onStale={vi.fn()} />)).toContain('不会读取内容');
  });

  it('shows escaped source with original line numbers and bounds the rendered rows', () => {
    const source = '<script>unsafe()</script>\r\n<img src="https://example.invalid">\n' + 'row\n'.repeat(500);
    const html = renderToStaticMarkup(<ArtifactSource text={source} />);
    expect(html).not.toMatch(/<script|<img/);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('data-line="160"');
    expect(html).not.toContain('data-line="161"');
    expect(html).toContain('下一页');
  });
});

describe('交付快照读取', () => {
  it('requires a fully scoped and coherent manifest, even for valid responses', async () => {
    const fetch = respond(manifest);
    expect(await readManifest(pin)).toEqual({ status: 'ready', value: manifest });
    expect(fetch).toHaveBeenCalledWith('/api/runs/inspection/nodes/photos/published-files?' +
      new URLSearchParams({ expectedCommit: pin.commit, expectedRevision: pin.revision }), expect.objectContaining({ cache: 'no-store' }));
    respond({ ...manifest, files: [file, file, restricted, image] });
    expect((await readManifest(pin)).status).toBe('unsupported');
    respond({ ...manifest, revision: 'new' });
    expect((await readManifest(pin)).status).toBe('stale');
    respond({}, 409);
    expect((await readManifest(pin)).status).toBe('stale');
    respond({}, 503);
    expect((await readManifest(pin)).status).toBe('offline');
  });

  it('encodes one exact path and refuses to reuse another task, version, path or body', async () => {
    const content = { ...pin, ...file, text: '0123456789' };
    const fetch = respond(content);
    expect((await readArtifact(pin, restricted)).status).toBe('unsupported');
    expect(fetch).not.toHaveBeenCalled();
    expect(await readArtifact(pin, file)).toEqual({ status: 'ready', value: content });
    expect(fetch).toHaveBeenCalledWith('/api/runs/inspection/nodes/photos/published-files/content?' +
      new URLSearchParams({ expectedCommit: pin.commit, expectedRevision: pin.revision, path: file.path }),
      expect.objectContaining({ cache: 'no-store' }));
    for (const changed of [{ runId: 'other' }, { nodeId: 'other' }, { commit: 'b'.repeat(40) }, { revision: 'r9' },
      { path: 'other' }, { kind: 'image' }, { bytes: 11 }]) {
      respond({ ...content, ...changed });
      expect((await readArtifact(pin, file)).status).toBe('stale');
    }
    respond({ ...content, text: undefined });
    expect((await readArtifact(pin, file)).status).toBe('unsupported');
  });

  it('never loads a remote image, SVG or HTML data URL', async () => {
    for (const dataUrl of ['https://example.invalid/img.png', 'data:image/svg+xml;base64,AAAA', 'data:text/html;base64,AAAA']) {
      respond({ ...pin, ...image, dataUrl });
      expect((await readArtifact(pin, image)).status).toBe('unsupported');
    }
    respond({ ...pin, ...image, dataUrl: 'data:image/png;base64,AAAA' });
    expect((await readArtifact(pin, image)).status).toBe('ready');
  });

  it('posts both version pins and disposes mismatched or expired previews', async () => {
    const id = 'd'.repeat(48);
    const result = { ...pin, id, assetBase: 'http://127.0.0.1:3333/' + id + '/', html: '<h1>巡点</h1>',
      expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const open = () => startWorkspacePreview(pin.runId, pin.nodeId, pin.commit, pin.revision);
    const fetch = respond(result);
    expect(await open()).toEqual(result);
    expect(fetch).toHaveBeenCalledWith('/api/runs/inspection/nodes/photos/preview', expect.objectContaining({
      body: JSON.stringify({ commit: pin.commit, revision: pin.revision }), method: 'POST',
    }));
    for (const changed of [{ commit: 'b'.repeat(40) }, { revision: undefined }, { revision: 'different' }]) {
      const stale = respond({ ...result, ...changed });
      await expect(open()).rejects.toBeInstanceOf(PreviewVersionError);
      expect(stale).toHaveBeenCalledWith('/api/workspace-previews/' + id, { method: 'DELETE', keepalive: true });
    }
    const expired = respond({ ...result, expiresAt: manifest.at });
    await expect(open()).rejects.toThrow('过期');
    expect(expired).toHaveBeenCalledTimes(2);
  });
});
