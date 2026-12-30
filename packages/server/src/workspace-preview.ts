import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { extname } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { RunFacts } from '@orchestrator/core';
import { checkedText, checkPublishedRef, fileKind, imageType, publishedBlobs, readPublishedBlob, SnapshotChanged, SnapshotError as PreviewError } from './published-snapshot.js';
import { localWorkbench, readablePublishedSelection } from './published-files.js';
import type { RunStore } from './store.js';

type Scope = { path: string; bytes: number }[];
const mime: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
};
const oid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const assetPath = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;
const cap = 1024 * 1024;
const ttl = 5 * 60_000;

async function readSnapshot(root: string, runId: string, nodeId: string, commit: string, scope?: Scope) {
  const sizes = scope && new Map(scope.map(file => [file.path, file.bytes]));
  const entries = await publishedBlobs(root, runId, nodeId, commit, scope?.map(file => file.path));
  const blobs: { path: string; hash: string; size: number }[] = [];
  let bytes = 0;
  for (const [path, { hash, size }] of entries) {
    if (!assetPath.test(path) || path.includes('..') || path.length > 240 ||
        (path !== 'index.html' && !mime[extname(path).toLowerCase()])) continue;
    if (sizes && !['text', 'image'].includes(fileKind(path, size))) continue;
    if (sizes && sizes.get(path) !== size) throw new PreviewError('静态资源与交付记录不一致。');
    bytes += size;
    if (size > cap || bytes > 8 * cap || blobs.length >= 64) {
      throw new PreviewError('这个静态候选超出预览限制（64 个资源、单文件 1 MiB、总计 8 MiB）。');
    }
    blobs.push({ path, hash, size });
  }
  if (!blobs.some((blob) => blob.path === 'index.html' && blob.size > 0)) {
    throw new PreviewError('该提交没有受 Git 跟踪的根目录 index.html。预览不运行构建、命令或后端。');
  }
  const assets = new Map<string, Buffer>();
  for (let offset = 0; offset < blobs.length; offset += 4) {
    await Promise.all(blobs.slice(offset, offset + 4).map(async ({ path, hash, size }) => {
      const data = await readPublishedBlob(root, { hash, size });
      const ext = extname(path).toLowerCase();
      if (ext === '.css') checkedText(data);
      else if (ext !== '.ico' && path !== 'index.html') imageType(path, data);
      assets.set(path, data);
    }));
  }
  return assets;
}

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Preview is not listening');
  return '127.0.0.1:' + address.port;
}

export class WorkspacePreviews {
  private active = new Map<string, { server: Server; timer: NodeJS.Timeout }>();
  private pending = 0;
  private closed = false;

  async open(root: string, runId: string, nodeId: string, commit: string, scope?: Scope) {
    if (this.closed || this.active.size + this.pending >= 4) throw new PreviewError('预览已达上限，请关闭其他预览后重试。');
    this.pending++;
    let server: Server | undefined;
    try {
      const assets = await readSnapshot(root, runId, nodeId, commit, scope);
      const html = checkedText(assets.get('index.html')!);
      await checkPublishedRef(root, runId, nodeId, commit);
      assets.delete('index.html'); // Never make raw documents navigable.
      const id = randomBytes(24).toString('hex');
      const prefix = '/' + id + '/';
      let host: string;
      server = createServer({ requestTimeout: 3000, headersTimeout: 3000, keepAliveTimeout: 1000, maxHeaderSize: 8192 }, (req, res) => {
        const key = req.url?.startsWith(prefix) ? req.url.slice(prefix.length) : '';
        const data = assets.get(key);
        const extension = extname(key).toLowerCase();
        const destination = extension === '.css' ? 'style' : 'image';
        if (req.headers.host !== host || req.method !== 'GET' || !data || req.headers['sec-fetch-dest'] !== destination) {
          res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': mime[extension]!,
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
        }).end(data);
      });
      server.maxConnections = 16;
      host = await listen(server);
      if (this.closed) throw new PreviewError('预览服务已关闭。');
      const timer = setTimeout(() => this.dispose(id), ttl);
      timer.unref();
      this.active.set(id, { server, timer });
      server.unref();
      return { id, assetBase: 'http://' + host + prefix, html, expiresAt: new Date(Date.now() + ttl).toISOString(), commit };
    } catch (failure) {
      server?.close();
      if (failure instanceof PreviewError) throw failure;
      throw new PreviewError('无法读取已发布的 Git 快照，或首页不是 UTF-8。请检查项目目录和版本。');
    } finally {
      this.pending--;
    }
  }

  dispose(id: string) {
    const preview = this.active.get(id);
    if (!preview) return;
    this.active.delete(id);
    clearTimeout(preview.timer);
    preview.server.close();
    preview.server.closeAllConnections();
  }

  close() {
    this.closed = true;
    for (const id of this.active.keys()) this.dispose(id);
  }
}

export function registerWorkspacePreviews(
  app: FastifyInstance,
  snapshot: (id: string) => RunFacts | undefined,
  workspace: (id: string) => string | undefined,
  store?: RunStore,
) {
  const previews = new WorkspacePreviews();
  app.addHook('onClose', () => previews.close());
  app.post<{ Params: { id: string; nodeId: string }; Body: { commit?: unknown; revision?: unknown } }>(
    '/api/runs/:id/nodes/:nodeId/preview',
    async (request, reply) => {
      const { id, nodeId } = request.params;
      reply.header('Cache-Control', 'no-store');
      if (!localWorkbench(request)) return reply.code(403).send({ message: '请在本机工作台打开预览。' });
      const commit = request.body?.commit;
      const revision = request.body?.revision;
      const current = () => {
        const node = snapshot(id)?.nodes[nodeId];
        return node?.type === 'implement' && node.finishedAt && !node.failureReason ? node.publishedCommit : undefined;
      };
      const root = workspace(id);
      if (typeof commit !== 'string' || !oid.test(commit) || (!store&&current()!==commit) || !root) {
        return reply.code(409).send({ message: '该节点没有对应的本地发布版本，请刷新节点后重试。' });
      }
      // Existing node previews may predate receipts. An explicit revision must
      // never fall back to the legacy whole-commit asset list.
      const receipt = store && snapshot(id)?.nodes[nodeId]?.delivery;
      const expected = revision === undefined ? receipt?.revision : revision;
      const selected = () => store && typeof expected === 'string' ? readablePublishedSelection(store, id, nodeId, commit, expected) : undefined;
      const selection = await selected();
      if ((receipt || revision !== undefined || current()!==commit) && (!selection || selection.root !== root)) {
        return reply.code(409).send({ message: '交付版本已变化，请返回交付档案重新选择。' });
      }
      try {
        const result = await previews.open(root, id, nodeId, commit, selection?.files);
        if ((!selection&&current() !== commit) || workspace(id) !== root || selection?.fingerprint !== (await selected())?.fingerprint ||
            (store && !selection && snapshot(id)?.nodes[nodeId]?.delivery)) {
          previews.dispose(result.id);
          return reply.code(409).send({ message: '已发布版本发生变化，请刷新后重新预览。' });
        }
        return reply.send(selection ? { ...result, revision: selection.entry.revision } : result);
      } catch (error) {
        if (!(error instanceof PreviewError)) throw error;
        return reply.code(revision !== undefined && error instanceof SnapshotChanged ? 409 : 422).send({ message: error.message });
      }
    },
  );
  app.delete<{ Params: { token: string } }>('/api/workspace-previews/:token', async (request, reply) => {
    previews.dispose(request.params.token);
    return reply.code(204).send();
  });
}
