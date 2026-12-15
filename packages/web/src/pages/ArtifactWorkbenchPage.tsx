import { ArrowLeft, ChevronRight, File, FileCode2, FileMinus2, FolderOpen, GitCommitHorizontal, Image, LockKeyhole } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { WorkspacePreviewPanel } from '../components/run/WorkspacePreviewPanel';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Notice, PageHeading, SearchControl } from '../components/ui/Workspace';
import { readArtifactPin, readManifest, type ArtifactFile, type ArtifactManifest } from '../lib/artifact-workbench';
import { affectsDeliveryIndex, deliveryLink, type DeliveryPin } from '../lib/delivery-library';
import { useLiveRefresh } from '../lib/use-api';
import { useLiveSnapshot } from '../lib/use-live-snapshot';
import { usePageTitle } from '../lib/use-page-title';
import { ArtifactReader } from './ArtifactContent';
import './artifact-workbench.css';

const fileKinds = {
  text: [FileCode2, '文本'], image: [Image, '图片'], binary: [File, '不支持'],
  large: [File, '过大'], unavailable: [File, '不可读'], restricted: [LockKeyhole, '受限'],
} as const;

function FileList({ item, selected, choose }: {
  item: ArtifactManifest; selected?: string; choose: (path: string) => void;
}) {
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const term = query.toLowerCase().trim();
  const matches = (path: string) => path.toLowerCase().includes(term);
  const files = item.files.filter(file => matches(file.path));
  const removed = item.removed.filter(matches);
  return <section className="artifact-files" aria-label="本任务的文件">
    <div className="artifact-list-head">
      <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
        <span className="inline-flex items-center gap-2"><FolderOpen aria-hidden="true" className="size-4 text-accent" />交付文件</span>
        <span role="status" className="text-xs font-normal tabular-nums text-muted">
          {term ? '匹配 ' + (files.length + removed.length) + ' / ' + (item.fileCount + item.removedCount) + ' 个'
            : item.fileCount + ' 个 · 删除 ' + item.removedCount + ' 个'}
        </span>
      </h2>
      <SearchControl inputRef={searchRef} label="搜索文件名或路径" value={query} onChange={setQuery} />
    </div>
    <div className="artifact-list-scroll">
      {!files.length && !removed.length && <p role="status" className="p-3 text-xs text-muted">未找到匹配的文件。
        <Button size="sm" variant="link" onClick={() => { setQuery(''); searchRef.current?.focus(); }}>清除搜索</Button></p>}
      {files.map(file => {
        const [Icon, label] = fileKinds[file.kind];
        const at = file.path.lastIndexOf('/');
        return <button key={file.path} type="button" data-artifact-path={file.path}
          aria-pressed={file.path === selected} onClick={() => choose(file.path)} title={file.path}>
          <Icon className="size-4" aria-hidden="true" />
          <span><bdi>{file.path.slice(at + 1)}</bdi>{at >= 0 && <small><bdi>{file.path.slice(0, at + 1)}</bdi></small>}</span>
          <small>{label}</small>
        </button>;
      })}
      {removed.length > 0 && <section className="artifact-removed" aria-label="已删除文件">
        <h3 className="text-xs font-medium">本版已删除</h3>
        {removed.map(path => <p key={path}><FileMinus2 className="size-4 shrink-0" aria-hidden="true" /><bdi>{path}</bdi></p>)}
      </section>}
    </div>
  </section>;
}

export function ArtifactWorkspace({ item, onStale }: { item: ArtifactManifest; onStale: () => void }) {
  const [selection, setSelection] = useState({ path: '', generation: 0 });
  const file: ArtifactFile | undefined = item.files.find(f => f.path === selection.path);
  const reader = item.fileCount
    ? <ArtifactReader pin={item} file={file} onStale={onStale} />
    : <Notice>这次交付只删除了文件。请前往验收台查看删除前后的差异。</Notice>;
  return <div data-artifact-state="ready" className="space-y-3">
    {item.runner === 'mock' && <Notice>本地服务处于回放模式，不代表真实模型的交付。</Notice>}
    <Card className="artifact-card">
      <div className="artifact-identity">
        <div className="min-w-0">
          <h2>{item.nodeTitle || item.nodeId}</h2>
          <p>{item.runTitle || item.runId}</p>
        </div>
        <details>
          <summary><GitCommitHorizontal className="size-4" aria-hidden="true" />固定版本 <code>{item.commit.slice(0, 8)}</code>
            <ChevronRight className="size-4" aria-hidden="true" />
          </summary>
          <p>提交 <code>{item.commit}</code></p><p>版本 <code>{item.revision}</code></p>
          <p>任务 <code>{item.runId} / {item.nodeId}</code></p>
        </details>
        <div className="studio-actions">
          <Link className={buttonStyles({ size: 'sm', variant: 'secondary' })} to={deliveryLink(item, 'evidence')}>交付证据</Link>
          <Link data-artifact-review="" className={buttonStyles({ size: 'sm' })} to={deliveryLink(item, 'review')}>打开验收台</Link>
        </div>
      </div>
      <div className="artifact-grid">
        <FileList item={item} selected={file?.path}
          choose={path => setSelection(current => ({ path, generation: current.generation + 1 }))} />
        <div className="artifact-viewer">
          {item.previewable ?
            <WorkspacePreviewPanel key={selection.generation} runId={item.runId} nodeId={item.nodeId}
              commit={item.commit} revision={item.revision} onStale={onStale}>{reader}</WorkspacePreviewPanel>
          : <>
            {!!item.fileCount && <p className="artifact-unavailable">没有可预览的根目录 index.html。可阅读文件，不执行构建命令或程序。</p>}
            {reader}
          </>}
        </div>
      </div>
    </Card>
  </div>;
}

function WorkspaceData({ pin }: { pin: DeliveryPin }) {
  const { data, loading, connected, reload, refresh } = useLiveSnapshot(async () => {
    const result = await readManifest(pin);
    return result.status === 'offline' ? null : result;
  });
  const [stale, setStale] = useState(false);
  const invalidate = useCallback(() => setStale(true), []);
  useLiveRefresh(connected && !stale && data?.status === 'ready', refresh, {
    runId: pin.runId, refreshIntervalMs: 750, accepts: ({ raw }) => affectsDeliveryIndex(raw?.type),
  });
  if (loading) return <Notice tone="loading">正在核对交付清单和提交版本…</Notice>;
  if (stale || data?.status === 'stale') return <div data-artifact-state="stale"><Notice tone="warning">
    交付版本已变化，或项目未载入。请返回交付档案重新选择，不会自动打开其他版本。
  </Notice></div>;
  if (data?.status !== 'ready') return <div data-artifact-state="unavailable">
    <Notice tone="warning">{data ? '无法核对已发布的 Git 快照。请检查本地项目目录和交付版本。' : '无法读取交付清单，请检查本机服务。'}
      <Button size="sm" variant="ghost" onClick={reload}>重试</Button>
    </Notice>
  </div>;
  return <ArtifactWorkspace item={data.value} onStale={invalidate} />;
}

export function ArtifactWorkbenchPage() {
  usePageTitle('成果工作台');
  const { runId, nodeId } = useParams();
  const [params] = useSearchParams();
  const demo = params.getAll('demo').includes('1');
  const pin = readArtifactPin(runId, nodeId, params);
  return <div className="studio-page" data-artifact-workbench="">
    <PageHeading title="成果工作台" detail="核对单个任务的已发布文件。浏览和预览不会改变验收或审批结果。"
      actions={<Link className={buttonStyles({ size: 'sm', variant: 'secondary' })} to={demo ? '/deliveries?demo=1' : '/deliveries'}>
        <ArrowLeft aria-hidden="true" className="size-3.5" />返回交付档案
      </Link>} />
    {demo ? <Notice>示例回放不读取本机交付文件。</Notice> :
      !pin ? <Notice tone="warning">交付链接不完整或版本有歧义，请从交付档案重新打开。</Notice> :
      <WorkspaceData key={JSON.stringify(pin)} pin={pin} />}
  </div>;
}
