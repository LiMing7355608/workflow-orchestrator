import { ArrowDownRight, ChevronDown, Download, File, FileCode2, FileText, Folder, Image as ImageIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { runVersion } from '../../lib/run-version';
import { nodeFileHref } from '../../lib/api';
import { formatClock, formatDateTime, formatFileSize } from '../../lib/format';
import type { BlackboardView } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { deliveryNodes } from './monitor-data';
import { artifactEvidenceState } from '../run/NodeArtifactEvidence';
import { MarkdownText } from '../ui/MarkdownDocument';
import { OpenLocalDelivery } from '../run/OpenLocalDelivery';
import { readableWorkDocument } from '../../lib/readable-work-document';

function fileKind(path: string) {
  const name = path.split('/').at(-1) ?? path;
  const extension = /\.[A-Za-z0-9]+$/.exec(name)?.[0]?.slice(1).toUpperCase() ?? '';
  let Icon = File;
  if (['MD', 'TXT', 'DOC', 'DOCX', 'PDF'].includes(extension)) Icon = FileText;
  if (['HTML', 'CSS', 'JS', 'TS', 'JSON', 'TSX', 'PY', 'JAVA'].includes(extension)) Icon = FileCode2;
  if (['PNG', 'JPEG', 'JPG', 'SVG', 'WEBP'].includes(extension)) Icon = ImageIcon;
  return { name, extension, Icon };
}

export function MonitorDeliveries({ run, board, boardLoading, onNode, onEvents, renderTopology }: {
  run: WorkflowRunDetail; board: BlackboardView | null; boardLoading?: boolean;
  onNode: (id: string) => void; onEvents: () => void; renderTopology: (delivery: ReactNode, open: (kind: 'files' | 'reports') => void) => ReactNode;
}) {
  const evidence = run.nodes.filter((node) => node.type === 'implement' && (node.delivery || node.recovery || node.verification ||
    node.status === 'completed' || (run.artifactGate && node.status === 'running'))).map((node) => ({
      node, state: artifactEvidenceState(node, run.artifactGate, run.artifactExpectation),
    }));
  const evidenceGroups = [
    { tone: 'issue', label: '需复核', items: evidence.filter(({ state }) => state === 'failed' || state === 'unavailable' || state === 'stale') },
    { tone: 'checking', label: '待检查', items: evidence.filter(({ state }) => state === 'pending') },
    { tone: 'passed', label: '规则通过', items: evidence.filter(({ state }) => state === 'passed') },
    { tone: 'unknown', label: '未验证', items: evidence.filter(({ state }) => state === 'unverified') },
  ];
  const [fileLimit, setFileLimit] = useState(5);
  const [fileScope, setFileScope] = useState<'integrated' | 'task'>('integrated');
  const { integrated, tasks } = deliveryNodes(run.nodes);
  const useIntegrated = Boolean(integrated && (fileScope === 'integrated' || tasks.length === 0));
  const chosen = useIntegrated && integrated ? [integrated] : tasks;
  const localDirectory = useIntegrated ? board?.resultDirectory ?? board?.deliveryDirectory : board?.deliveryDirectory;
  const fileCount = chosen.reduce((count, node) => count + (node.delivery?.fileCount ?? 0), 0);
  const files = chosen.flatMap((node) => node.delivery?.files.map((file) => ({
    ...file, nodeId: node.id, delivery: node.delivery!, at: node.finishedAt, task: node.title,
  })) ?? []);
  const reports = (board?.entries ?? []).filter((entry) => entry.source === 'agent').slice(-5).reverse();
  const failures = run.nodes.filter((node) => node.status === 'failed');
  const highlights = run.events.filter((event) => event.type === 'review' || event.type === 'approval').slice(-3).reverse();
  const deliveryActive = run.nodes.some((node) => node.action === 'merge' && node.status === 'running');
  const deliveryState = run.conditionalDelivery?.status==='conditional-completed'?'completed':board?.resultDirectory || board?.hasOutput ? 'completed' : deliveryActive ? 'running' :
    run.nodes.some((node) => node.action === 'merge' && node.status === 'failed') ? 'failed' : 'pending';

  const missingBoard = !board && (boardLoading ? '读取中…' : '记录未读取');
  const [detail, setDetail] = useState<'files' | 'reports'>();
  const detailId = useId();
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const detailFocus = useRef(false);
  const fileButton = useRef<HTMLButtonElement>(null);
  const reportButton = useRef<HTMLButtonElement>(null);
  function focusDetails() {
    detailHeading.current?.focus({ preventScroll: true });
    detailHeading.current?.scrollIntoView({ block: 'start' });
  }
  function showDetail(kind: 'files' | 'reports') {
    if (detail === kind) { focusDetails(); return; }
    detailFocus.current = true;
    setDetail(kind);
  }
  useEffect(() => {
    if (detail && detailFocus.current) { detailFocus.current = false; focusDetails(); }
  }, [detail]);

  const overview = <section className="monitor-deliveries monitor-glass-delivery" aria-label="产物与报告">
    <header className="monitor-section-heading">
      <h3><Folder aria-hidden="true" />{runVersion(run) && runVersion(run) + ' · '}产物与报告</h3>
      <span className="monitor-glass-status" data-state={deliveryState}>{deliveryState === 'completed' ? (run.conditionalDelivery?'条件已交付':'已交付') :
        deliveryState === 'running' ? '交付中' : deliveryState === 'failed' ? '交付失败' : missingBoard || '待集成'}</span>
    </header>
    {run.conditionalDelivery&&<div className="monitor-evidence"><span>{run.conditionalDelivery.packageFile} · {formatFileSize(run.conditionalDelivery.packageBytes)}</span>{run.conditionalDelivery.status==='conditional-completed'&&<a href={run.conditionalDelivery.packageUrl} className="text-accent">下载已核验 ZIP</a>}<small>正式干净机复演未验证</small></div>}
    {evidence.length > 0 && <div className="monitor-evidence" aria-label="实现节点验收证据">
      <span>交付验证</span>
      <div>{evidenceGroups.filter(({ items }) => items.length).map(({ tone, label, items }) => <button key={tone}
        type="button" data-tone={tone} onClick={() => onNode(items[0]!.node.id)}
        aria-label={label + ' ' + items.length + ' 项，查看 ' + items[0]!.node.title}>
        {label} <strong>{items.length}</strong>
      </button>)}</div>
    </div>}
    <div className="monitor-delivery-grid">
      <button ref={fileButton} type="button" className="monitor-surface monitor-delivery-summary" data-flow-row="files"
        data-delivery-port="files" data-brand="blue" data-state={deliveryState === 'pending' && files.length > 0 ? 'completed' : deliveryState}
        aria-expanded={detail === 'files'} aria-controls={detailId} onClick={() => showDetail('files')}>
        <span className="monitor-port monitor-port-target" data-flow-end="files" aria-hidden="true" />
        <Folder aria-hidden="true" /><strong>产物</strong>
        <small>{fileCount ? fileCount + ' 个文件' : board?.hasOutput ? 'ZIP' : missingBoard || '0 个文件'}</small><ArrowDownRight aria-hidden="true" />
      </button>
      <button ref={reportButton} type="button" className="monitor-surface monitor-delivery-summary" data-flow-row="reports"
        data-delivery-port="reports" data-brand="teal"
        data-state={failures.length || run.planFailure ? 'failed' : run.nodes.some((node) => node.type === 'review' && node.status === 'running') ? 'running' :
          reports.length || highlights.length ? 'completed' : 'pending'}
        aria-expanded={detail === 'reports'} aria-controls={detailId} onClick={() => showDetail('reports')}>
        <span className="monitor-port monitor-port-target" data-flow-end="reports" aria-hidden="true" />
        <FileText aria-hidden="true" /><strong>任务报告</strong>
        <small>{failures.length || run.planFailure ? '有待复核项' : reports.length || highlights.length ? '查看记录' : missingBoard || '暂无记录'}</small><ArrowDownRight aria-hidden="true" />
      </button>
    </div>
    {board?.resultDirectory && integrated?.delivery && <div className="mt-2">
      <OpenLocalDelivery runId={run.id} revision={integrated.delivery.revision} path={board.resultDirectory}/>
    </div>}
    {board?.hasOutput && <a className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:underline" href={'/api/runs/' + encodeURIComponent(run.id) + '/output' + (board.outputRevision ? '?revision=' + encodeURIComponent(board.outputRevision) : '')}>
      <Download className="size-3.5" aria-hidden="true" />导出 ZIP
    </a>}
  </section>;

  return <>{renderTopology(overview, showDetail)}
    <section id={detailId} className="monitor-surface monitor-delivery-detail" hidden={!detail} aria-label="交付明细">
      {detail && <header className="monitor-delivery-heading">
        <h4 ref={detailHeading} tabIndex={-1}>{detail === 'files' ? '产物文件' : '任务报告'}</h4>
        <button type="button" className="monitor-detail-close" onClick={() => {
          setDetail(undefined);
          (detail === 'files' ? fileButton : reportButton).current?.focus();
        }}>收起明细</button>
      </header>}
      {detail === 'files' && <div>
        {integrated && tasks.length > 0 && <div className="monitor-file-switch">
          <button type="button" aria-pressed={useIntegrated} onClick={() => { setFileScope('integrated'); setFileLimit(5); }}>集成交付</button>
          <button type="button" aria-pressed={!useIntegrated} onClick={() => { setFileScope('task'); setFileLimit(5); }}>节点文件</button>
        </div>}
        {localDirectory && <details className="monitor-storage">
          <summary><Folder aria-hidden="true" />本地保存位置<ChevronDown aria-hidden="true" /></summary>
          <p className="select-all">{localDirectory}</p>
        </details>}
        <ul className="monitor-files">
          {files.slice(0,fileLimit).map((file) => {
            const { name, extension, Icon } = fileKind(file.path);
            const projectStorage = file.delivery.storage === 'project';
            const actualDirectory = useIntegrated ? board?.resultDirectory : board?.nodeDirectories?.[file.nodeId]?.task;
            const directory = actualDirectory ?? (projectStorage ? board?.deliveryDirectory : board?.directory);
            const delimiter = directory?.includes('\\') ? '\\' : '/';
            const base = useIntegrated ? [projectStorage ? 'result' : 'output', file.delivery.revision] :
              [...(file.delivery.storage === 'evidence' ? ['evidence', 'tasks'] : [projectStorage ? 'tasks' : 'deliveries']), file.nodeId, file.delivery.revision];
            const path = directory ? [directory, ...(actualDirectory ? [] : base), ...file.path.split('/')].join(delimiter) : file.path;
            return <li key={file.nodeId + '/' + file.path}>
              <a className="monitor-file" href={nodeFileHref(run.id, file.nodeId, file.path, file.delivery.revision)}
                title={[path, file.task, file.at ? formatDateTime(file.at) + ' ' + formatClock(file.at) : undefined].filter(Boolean).join('\n')}>
                <span className="monitor-file-icon"><Icon aria-hidden="true" /></span>
                <span className="monitor-file-info">
                  <strong>{name}</strong>
                  <span className="monitor-file-path">{file.path}</span>
                  <span className="monitor-file-meta">
                    {extension || '文件'} · {formatFileSize(file.bytes)}
                    {file.at && <> · <time dateTime={file.at}>{formatClock(file.at)}</time></>}
                  </span>
                </span>
                <Download className="monitor-file-action" aria-hidden="true" />
              </a>
            </li>;
          })}
        </ul>
        {files.length > fileLimit && <button type="button" className="monitor-reveal"
          onClick={() => setFileLimit((visible) => visible + 8)}>显示更多文件（{files.length - fileLimit}）</button>}
        {files.length === 0 && <p className="monitor-empty">{board?.resultDirectory ? '已生成成品目录' :
          board?.hasOutput ? '可下载历史集成包' : missingBoard || '等待落盘文件'}</p>}
        {fileCount > files.length && <p className="monitor-file-limit">列出 {files.length} 个，其余文件可在本地目录查看</p>}
        {board?.archiveStatus === 'held' && <p className="monitor-empty">{board.releaseGate?.message ?? 'ZIP 归档核验未通过。'}</p>}
        {board?.archiveStatus === 'unavailable' && <p className="monitor-empty">已集成源码，但 ZIP 不可用。请查看本地成品目录。</p>}
      </div>}
      {detail === 'reports' &&
        <div className="monitor-report-list">
          {run.planFailure && <button type="button" className="monitor-error" onClick={onEvents}>
            <strong>任务拆解失败</strong><span>{run.planFailure.message}</span>
          </button>}
          {failures.map((node) => <button type="button" className="monitor-error" key={node.id} onClick={() => onNode(node.id)}>
            <strong>{node.title}</strong><span>{node.failureReason || '查看执行日志'}</span>
            {node.recovery && <span>已保留 {node.recovery.fileCount} 个待验收文件</span>}
          </button>)}
          {reports.map((entry) => <details className="monitor-report" key={entry.id}>
            <summary><span><strong title={entry.author}>{entry.author}</strong>
              <time dateTime={entry.at}>{formatClock(entry.at)}</time>
              <span className="monitor-report-teaser" aria-hidden="true">{entry.text}</span>
            </span><ChevronDown aria-hidden="true" /></summary>
            <MarkdownText text={readableWorkDocument(entry.text)} className="monitor-report-content" />
          </details>)}
          {highlights.map((event) => <button type="button" className="monitor-log" key={event.id}
            onClick={() => event.nodeId ? onNode(event.nodeId) : onEvents()}>
            <span>{event.message}</span><time dateTime={event.at}>{formatClock(event.at)}</time>
          </button>)}
          {!reports.length && !highlights.length && !failures.length && !run.planFailure &&
            <p className="monitor-empty">{missingBoard || '等待任务摘要与审查结果'}</p>}
        </div>}
    </section>
  </>;
}
