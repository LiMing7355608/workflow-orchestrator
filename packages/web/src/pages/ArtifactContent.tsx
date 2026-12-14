import { FileCode2, WrapText } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../components/ui/Button';
import { Notice, SearchControl } from '../components/ui/Workspace';
import { readArtifact, type ArtifactContent, type ArtifactFile, type ArtifactRead } from '../lib/artifact-workbench';
import type { DeliveryPin } from '../lib/delivery-library';

const pageSize = 160;
const unsupported = {
  binary: '此类型暂不支持在线查看，可在验收台核对版本差异。',
  large: '文件超过阅读上限（文本 512 KiB、图片 1 MiB），未读取内容。',
  unavailable: '没有找到与交付记录一致的普通文件，不能读取。',
  restricted: '这是隐藏文件或可能含密钥的文件，工作台不会读取内容。',
};

export function ArtifactSource({ text }: { text: string }) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [wrap, setWrap] = useState(false);
  // Bound rendered rows even for a 512 KiB text file containing mostly newlines.
  const lines = useMemo(() => text.split(/\r\n?|\n/), [text]);
  const matches = useMemo(() => {
    const term = query.toLowerCase();
    if (!term) return null;
    const indices: number[] = [];
    lines.forEach((line, index) => { if (line.toLowerCase().includes(term)) indices.push(index); });
    return indices;
  }, [lines, query]);
  if (!text) return <Notice>这个文件是空的。</Notice>;
  const count = matches?.length ?? lines.length;
  const start = page * pageSize, end = Math.min(start + pageSize, count);
  return <>
    <div className="artifact-bar">
      <SearchControl label="筛选包含关键词的行" value={query} onChange={value => { setQuery(value); setPage(0); }} />
      <Button size="sm" variant="ghost" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
        <WrapText className="size-3.5" aria-hidden="true" />自动换行
      </Button>
      <span role="status" className="text-xs text-muted">
        {query ? '匹配 ' + count + ' 行' : '共 ' + count + ' 行'}
        {count > pageSize && ' · ' + (start + 1) + '–' + end}
      </span>
      {count > pageSize && <div className="flex gap-1">
        <Button size="sm" variant="secondary" disabled={!page} onClick={() => setPage(page - 1)}>上一页</Button>
        <Button size="sm" variant="secondary" disabled={end >= count} onClick={() => setPage(page + 1)}>下一页</Button>
      </div>}
    </div>
    {!count ? <Notice>没有匹配行。清空关键词可查看完整文件。</Notice> :
      <pre key={JSON.stringify([page, query])} role="region" aria-label="文件源码" tabIndex={0}
        data-artifact-source="" data-wrap={wrap}>
        <code>{Array.from({ length: end - start }, (_, offset) => {
          const index = matches?.[start + offset] ?? start + offset;
          return <span key={index} className="artifact-line" data-line={index + 1}>{lines[index]}{'\n'}</span>;
        })}</code>
      </pre>}
  </>;
}

function RasterImage({ dataUrl, path }: { dataUrl: string; path: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Notice tone="warning">图片解码失败，无法显示。请核对交付文件是否完整。</Notice>;
  return <div className="artifact-image-stage">
    <img data-artifact-image="" alt={path} src={dataUrl} decoding="async" onError={() => setFailed(true)} />
  </div>;
}

function FileBody({ pin, file, onStale }: { pin: DeliveryPin; file: ArtifactFile; onStale: () => void }) {
  const [result, setResult] = useState<ArtifactRead<ArtifactContent>>();
  const [retry, setRetry] = useState(0);
  const { runId, nodeId, commit, revision } = pin;
  const { path, kind, bytes } = file;
  useEffect(() => {
    const controller = new AbortController();
    void readArtifact({ runId, nodeId, commit, revision }, { path, kind, bytes }, controller.signal).then(next => {
      if (controller.signal.aborted) return;
      if (next.status === 'stale') onStale();
      else setResult(next);
    });
    return () => controller.abort();
  }, [runId, nodeId, commit, revision, path, kind, bytes, retry, onStale]);
  if (!result) return <Notice tone="loading">正在读取已发布版本…</Notice>;
  if (result.status === 'offline') return <Notice tone="warning">文件读取失败，请检查本地服务。
    <Button size="sm" variant="ghost" onClick={() => { setResult(undefined); setRetry(retry + 1); }}>重试</Button></Notice>;
  if (result.status !== 'ready') return <Notice tone="warning">
    无法安全显示这个文件。请核对发布版本、文件格式及是否含有敏感信息。
  </Notice>;
  const body = result.value;
  return body.kind === 'text' ? <ArtifactSource text={body.text} /> : <RasterImage dataUrl={body.dataUrl} path={body.path} />;
}

export function ArtifactReader({ pin, file, onStale }: { pin: DeliveryPin; file?: ArtifactFile; onStale: () => void }) {
  if (!file) return <div className="artifact-placeholder">
    <FileCode2 className="size-7 text-accent" aria-hidden="true" />
    <h3>选择文件查看内容</h3>
    <p>按路径查找代码、文稿或图片。这里只读已发布的文件，不读取工作目录中的改动。</p>
  </div>;
  return <section aria-label="只读文件" className="min-w-0">
    <div className="artifact-bar">
      <h3 className="flex-1 text-sm font-semibold" aria-live="polite"><bdi>{file.path}</bdi></h3>
      <span className="text-xs text-muted">{file.bytes.toLocaleString('zh-CN')} 字节 · 只读</span>
    </div>
    {file.kind === 'text' || file.kind === 'image'
      ? <FileBody key={JSON.stringify([file.path, file.bytes, file.kind])} pin={pin} file={file} onStale={onStale} />
      : <Notice>{unsupported[file.kind]}</Notice>}
  </section>;
}
