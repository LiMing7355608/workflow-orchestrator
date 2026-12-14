import { useEffect, useState } from 'react';
import { fetchWorkflowTemplatePreview, type WorkflowTemplatePreview } from '../../lib/api';
import { nodeTypeMeta } from '../../lib/workflow-meta';
import { Button } from '../ui/Button';

export function useTemplatePreview(id: string | null) {
  const [review, setReview] = useState(0);
  const [result,setResult] = useState<{key:string;preview:WorkflowTemplatePreview|null}>();
  const key = JSON.stringify([id,review]);
  useEffect(() => {
    if (!id) return;
    const abort = new AbortController();
    void fetchWorkflowTemplatePreview(id,abort.signal).then(preview => {
      if (!abort.signal.aborted) setResult({key,preview});
    });
    return () => abort.abort();
  },[id,key]);
  return { preview: result?.key === key ? result?.preview : undefined,
    reload: () => setReview(previous=>previous+1) };
}

export function TemplatePreview({ preview, reload }: { preview?: WorkflowTemplatePreview|null; reload: () => void }) {
  if (!preview) return <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted" data-template-preview>
    <p role="status">{preview === null ? '暂时无法核对模板内容，不能创建草案。' : '正在读取模板…'}</p>
    {preview===null && <Button type="button" size="sm" variant="secondary" onClick={reload}>重读模板</Button>}
  </div>;
  const names = new Map(preview.nodes.map(node=>[node.id,node.title]));
  const layers = new Map<number,typeof preview.nodes>();
  for (const node of preview.nodes) {
    if (!layers.has(node.rank)) layers.set(node.rank,[]);
    layers.get(node.rank)!.push(node);
  }
  const count = (type: typeof preview.nodes[number]['type']) => preview.nodes.filter(node=>node.type===type).length;
  return <section aria-label="模板预览" data-template-preview className="mt-3 overflow-hidden rounded-xl border border-line bg-surface">
    <header className="space-y-1 [overflow-wrap:anywhere] bg-subtle/40 px-3 py-2.5">
      <h3 className="break-words text-sm font-semibold">{preview.name}</h3>
      <p className="text-xs text-muted">{preview.nodeCount} 个任务 · {layers.size} 个依赖层
        {' · '}{count('implement')} 个实现 · {count('review')} 个审查 · {count('approval')} 个人工审批</p>
      <p className="text-xs text-muted">同层不保证并行。请重新选择目录和角色，确认草案后才会派发。</p>
    </header>
    <ol className="workspace-scroll max-h-80 overscroll-contain divide-y divide-line overflow-y-auto" aria-label="按依赖层排列的模板任务">
      {[...layers].sort(([a],[b])=>a-b).map(([rank,nodes]) => <li key={rank} className="px-3 py-2.5">
        <p className="mb-1 text-xs font-medium text-muted">第 {rank} 层</p>
        <ul className="space-y-1">{nodes.map(node => {
          const type = node.action === 'merge' ? '集成交付' : nodeTypeMeta[node.type].label;
          return <li key={node.id} data-template-node={node.id}>
            <details className="rounded-lg border border-line px-2.5 py-1.5 text-xs">
              <summary className="cursor-pointer break-words font-medium">{node.title} <span className="ml-1 font-normal text-muted">· {type}</span></summary>
              <div className="mt-2 space-y-1.5 leading-5 [overflow-wrap:anywhere]">
                <p className="text-muted">前置任务：{node.dependsOn.length ? node.dependsOn.map(id=>names.get(id)??id).join('、') : '无'}</p>
                {node.deliverables.length > 0 && <p className="text-muted">约定产物：{node.deliverables.map(file=>file.path+(file.kind==='remove'?'（移除）':'')).join('、')}</p>}
                {node.acceptance.length ? <><p className="font-medium">验收条件</p>
                  <ul className="ml-4 list-disc">{node.acceptance.map((criterion,index)=><li key={index}>{criterion}</li>)}</ul></>
                  : <p className="text-muted">未记录验收条件</p>}
              </div>
            </details>
          </li>;
        })}</ul>
      </li>)}
    </ol>
    {preview.requireDeliverables && <p className="border-t border-line px-3 py-2 text-xs text-muted">模板要求实现节点声明交付产物。</p>}
  </section>;
}
