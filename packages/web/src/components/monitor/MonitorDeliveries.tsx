import { ChevronDown, Download, File, FileCode2, FileText, Folder, Image as ImageIcon } from 'lucide-react';
import { useState } from 'react';
import { nodeFileHref } from '../../lib/api';
import { formatClock, formatDateTime, formatFileSize } from '../../lib/format';
import type { BlackboardView } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { deliveryNodes } from './monitor-data';
import { MonitorStatus } from './MonitorStatus';

function fileKind(path: string) {
  const name = path.split('/').at(-1) ?? path;
  const extension = /\.[A-Za-z0-9]+$/.exec(name)?.[0]?.slice(1).toUpperCase() ?? '';
  let Icon = File;
  if (['MD', 'TXT', 'DOC', 'DOCX', 'PDF'].includes(extension)) Icon = FileText;
  if (['HTML', 'CSS', 'JS', 'TS', 'JSON', 'TSX', 'PY', 'JAVA'].includes(extension)) Icon = FileCode2;
  if (['PNG', 'JPEG', 'JPG', 'SVG', 'WEBP'].includes(extension)) Icon = ImageIcon;
  return { name, extension, Icon };
}

export function MonitorDeliveries({ run, board, onNode, onEvents }: {
  run: WorkflowRunDetail; board: BlackboardView | null;
  onNode: (id: string) => void; onEvents: () => void;
}) {
  const [fileScope, setFileScope] = useState<'integrated' | 'task'>('integrated');
  const { integrated, tasks } = deliveryNodes(run.nodes);
  const useIntegrated = Boolean(integrated && (fileScope === 'integrated' || tasks.length === 0));
  const chosen = useIntegrated && integrated ? [integrated] : tasks;
  const fileCount = chosen.reduce((count, node) => count + (node.delivery?.fileCount ?? 0), 0);
  const files = chosen.flatMap((node) => node.delivery?.files.map((file) => ({
    ...file, nodeId: node.id, delivery: node.delivery!, at: node.finishedAt, task: node.title,
  })) ?? []);
  const reports = (board?.entries ?? []).filter((entry) => entry.source === 'agent').slice(-5).reverse();
  const failures = run.nodes.filter((node) => node.status === 'failed');
  const highlights = run.events.filter((event) => event.type === 'review' || event.type === 'approval').slice(-3).reverse();
  const deliveryActive = run.nodes.some((node) => node.action === 'merge' && node.status === 'running');
  const deliveryState = board?.resultDirectory || board?.hasOutput ? 'completed' : deliveryActive ? 'running' :
    run.nodes.some((node) => node.action === 'merge' && node.status === 'failed') ? 'failed' : 'pending';

  return <section className="monitor-deliveries" aria-label="产物与报告">
    <header className="monitor-section-heading"><h3><Folder aria-hidden="true" />产物与报告</h3></header>
    <div className="monitor-delivery-grid">
      <section className="monitor-surface monitor-output" data-delivery-port="files" data-brand="blue" tabIndex={-1} aria-label="产物"
        data-state={deliveryState === 'pending' && files.length > 0 ? 'completed' : deliveryState}>
        <header className="monitor-delivery-heading" data-flow-row="files">
          <span className="monitor-port monitor-port-target" data-flow-end="files" aria-hidden="true" />
          <h4><Folder aria-hidden="true" />产物</h4>
          <span>{board?.hasOutput && fileCount === 0 && !integrated ? 'ZIP' : fileCount + ' 个文件'}</span>
        </header>
        {integrated && tasks.length > 0 && <div className="monitor-file-switch">
          <button type="button" aria-pressed={useIntegrated} onClick={() => setFileScope('integrated')}>集成交付</button>
          <button type="button" aria-pressed={!useIntegrated} onClick={() => setFileScope('task')}>节点文件</button>
        </div>}
        {(board?.resultDirectory || board?.deliveryDirectory) && <p className="monitor-file-limit select-all break-all"
          title="本地保存目录">{useIntegrated ? board.resultDirectory ?? board.deliveryDirectory : board.deliveryDirectory}</p>}
        <ul className="monitor-files" tabIndex={files.length > 3 ? 0 : undefined}>
          {files.map((file) => {
            const { name, extension, Icon } = fileKind(file.path);
            const projectStorage = file.delivery.storage === 'project';
            const directory = projectStorage ? board?.deliveryDirectory : board?.directory;
            const delimiter = directory?.includes('\\') ? '\\' : '/';
            const base = useIntegrated ? [projectStorage ? 'result' : 'output', file.delivery.revision] :
              [projectStorage ? 'tasks' : 'deliveries', file.nodeId, file.delivery.revision];
            const path = directory ? [directory, ...base, ...file.path.split('/')].join(delimiter) : file.path;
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
        {files.length === 0 && <p className="monitor-empty">{board?.resultDirectory ? '已生成成品目录' :
          board?.hasOutput ? '可下载历史集成包' : '等待落盘文件'}</p>}
        {fileCount > files.length && <p className="monitor-file-limit">列出 {files.length} 个，其余文件可在本地目录查看</p>}
        {board?.archiveStatus === 'unavailable' && <p className="monitor-empty">已集成源码，但 ZIP 不可用。请查看本地成品目录。</p>}
        {board?.hasOutput && <a className="monitor-archive" href={'/api/runs/' + encodeURIComponent(run.id) + '/output'}>
          <Download aria-hidden="true" />下载集成 ZIP
        </a>}
      </section>
      <section className="monitor-surface monitor-reports" data-delivery-port="reports" data-brand="teal" tabIndex={-1} aria-label="任务报告"
        data-state={failures.length || run.planFailure ? 'failed' : run.nodes.some((node) => node.type === 'review' && node.status === 'running') ? 'running' :
          reports.length || highlights.length ? 'completed' : 'pending'}>
        <header className="monitor-delivery-heading" data-flow-row="reports">
          <span className="monitor-port monitor-port-target" data-flow-end="reports" aria-hidden="true" />
          <h4><FileText aria-hidden="true" />任务报告</h4>
          <MonitorStatus state={deliveryState} label={deliveryState === 'completed' ? '已交付' :
            deliveryState === 'running' ? '交付中' : deliveryState === 'failed' ? '交付失败' : '待交付'} />
        </header>
        <div className="monitor-report-list" tabIndex={reports.length + highlights.length + failures.length > 4 ? 0 : undefined}>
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
            <p>{entry.text}</p>
          </details>)}
          {highlights.map((event) => <button type="button" className="monitor-log" key={event.id}
            onClick={() => event.nodeId ? onNode(event.nodeId) : onEvents()}>
            <span>{event.message}</span><time dateTime={event.at}>{formatClock(event.at)}</time>
          </button>)}
          {!reports.length && !highlights.length && !failures.length && !run.planFailure &&
            <p className="monitor-empty">等待任务摘要与审查结果</p>}
        </div>
      </section>
    </div>
  </section>;
}
