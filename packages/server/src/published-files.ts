import { conditionalTrialLocked } from './trial-reception.js';
import { isWorkspaceFilePath } from '@orchestrator/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { publishedForRun } from './delivery-library.js';
import { checkedText, checkPublishedRef, fileKind, imageType, publishedBlobs, readPublishedBlob, SnapshotChanged, SnapshotError } from './published-snapshot.js';
import { verifiedConditionalPreview } from './conditional-preview.js';
import type { RunStore } from './store.js';

const pin = z.object({
  expectedCommit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/),
  expectedRevision: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,127}$/i),
});
const content = pin.extend({ path: z.string().refine(isWorkspaceFilePath) }).strict();
const changed = '交付版本已变化或本地项目未载入，请返回交付档案重新选择。';
const pathLimit = 512;

export function localWorkbench(request: FastifyRequest) {
  const { origin, host, 'sec-fetch-site': site } = request.headers;
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host ?? '') &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.ip) &&
    (!site || site === 'same-origin' || site === 'none') &&
    (!origin || origin === 'http://' + host || (site === 'same-origin' && origin === 'http://127.0.0.1:5173'));
}

/** Never trust the route or a mutable worktree to choose the project or the version. */
export function publishedSelection(store: RunStore, id: string, nodeId: string, commit: string, revision: string) {
  const run = Object.hasOwn(store.snapshot.runs, id) && store.snapshot.runs[id];
  const root = store.projectWorkspace(id);
  if (!run || run.id !== id || !root || !Object.hasOwn(run.nodes, nodeId)) return;
  const entry = [...publishedForRun(store, run)].find(item => item.nodeId === nodeId);
  const node = run.nodes[nodeId], delivery = node?.delivery;
  if (!entry || !delivery || entry.commit !== commit || entry.revision !== revision) return;
  const paths = [...delivery.files.map(f => f.path), ...delivery.removed];
  if (paths.length > pathLimit || !paths.every(isWorkspaceFilePath) ||
      new Set(paths.map(path => path.normalize('NFC').toLowerCase())).size !== paths.length) return;
  const files = delivery.files.map(({ path, bytes }) => ({ path, bytes }));
  const removed = [...delivery.removed];
  return { root, entry, files, removed, fingerprint: JSON.stringify([root, entry, files, removed]) };
}

export async function readablePublishedSelection(store:RunStore,id:string,nodeId:string,commit:string,revision:string){
  const live=publishedSelection(store,id,nodeId,commit,revision);
  // A normal receipt-bound read must retain the original two mount checks.
  // Only an explicit conditional branch permits an alternate historical pin.
  if(live&&!await conditionalTrialLocked(live.root,id))return live;
  const history=await verifiedConditionalPreview(store,id);if(!history?.sourceRun||!history.view.branch?.reusedNodes.some(n=>n.id===nodeId&&n.commit===commit))return;
  const run=history.sourceRun,root=store.projectWorkspace(id),node=run.nodes[nodeId],delivery=node?.delivery;
  const entry=[...publishedForRun(store,run)].find(n=>n.nodeId===nodeId);
  if(!root||!entry||!delivery||entry.commit!==commit||entry.revision!==revision)return;
  const paths=[...delivery.files.map(f=>f.path),...delivery.removed];if(paths.length>pathLimit||!paths.every(isWorkspaceFilePath)||new Set(paths.map(p=>p.normalize('NFC').toLowerCase())).size!==paths.length)return;
  const files=delivery.files.map(({path,bytes})=>({path,bytes})),removed=[...delivery.removed];
  return {root,entry,files,removed,conditionalGraphVersion:history.view.branch!.sourceGraph,fingerprint:JSON.stringify([root,entry,files,removed,history.view.token])};
}
export function registerPublishedFiles(app: FastifyInstance, store: RunStore, runner: 'mock' | 'real') {
  for (const read of [false, true]) {
    const url = '/api/runs/:id/nodes/:nodeId/published-files' + (read ? '/content' : '');
    app.get<{ Params: { id: string; nodeId: string } }>(url, async (request, reply) => {
      reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
      if (!localWorkbench(request)) return reply.code(403).send({ message: '请在本机工作台查看交付文件。' });
      const parsed = (read ? content : pin.strict()).safeParse(request.query);
      if (!parsed.success) return reply.code(400).send({ message: '缺少有效的交付版本或文件路径。' });
      const { expectedCommit: commit, expectedRevision: revision } = parsed.data;
      const { id: runId, nodeId } = request.params;
      const current = () => readablePublishedSelection(store, runId, nodeId, commit, revision);
      const selection = await current();
      if (!selection) return reply.code(409).send({ message: changed });
      const { root, entry, files, removed } = selection;
      const path = 'path' in parsed.data ? parsed.data.path : undefined;
      const file = files.find(item => item.path === path);
      if (read && !file) return reply.code(409).send({ message: '该文件不在所选任务的交付清单中。' });
      try {
        const blobs = await publishedBlobs(root, runId, nodeId, commit, file ? [file.path] : files.map(f => f.path));
        let result: object;
        if (file) {
          const blob = blobs.get(file.path);
          if (!blob || blob.size !== file.bytes) throw new SnapshotError('无法核对已交付文件的类型或大小。');
          const kind = fileKind(file.path, file.bytes);
          if (kind !== 'text' && kind !== 'image') throw new SnapshotError('该文件类型受限或超过预览大小。');
          const data = await readPublishedBlob(root, blob);
          const body = kind === 'text' ? { text: checkedText(data) }
            : { dataUrl: 'data:' + imageType(file.path, data) + ';base64,' + data.toString('base64') };
          result = { runId, nodeId, commit, revision, ...file, kind, ...body };
        } else {
          const listing = files.map(({ path, bytes }) => ({
            path, bytes, kind: blobs.get(path)?.size === bytes ? fileKind(path, bytes) : 'unavailable',
          }));
          const previewable = listing.some(f => f.path === 'index.html' && f.bytes > 0 && f.kind === 'text');
          result = { ...entry, files: listing, removed, previewable, runner };
        }
        await checkPublishedRef(root, runId, nodeId, commit);
        if ((await current())?.fingerprint !== selection.fingerprint) return reply.code(409).send({ message: changed });
        return reply.send(result);
      } catch (error) {
        if (error instanceof SnapshotChanged) return reply.code(409).send({ message: changed });
        return reply.code(422).send({ message: error instanceof SnapshotError ? error.message :
          '无法读取已发布的 Git 快照或文件不是 UTF-8，请核对本地项目和版本。' });
      }
    });
  }
}
