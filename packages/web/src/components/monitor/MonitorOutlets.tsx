import { ArrowDownRight, FileText, FolderOutput } from 'lucide-react';

export function MonitorOutlets({ onOpen, filesLabel = '产物汇总', reportsLabel = '任务报告' }: {
  onOpen: (kind: 'files' | 'reports') => void;
  filesLabel?: string;
  reportsLabel?: string;
}) {
  return <div className="monitor-outlets" aria-label="交付出口">
    <button type="button" data-flow-row="files" data-brand="blue" onClick={() => onOpen('files')}>
      <FolderOutput aria-hidden="true" />{filesLabel}
      <ArrowDownRight size={13} className="monitor-outlet-jump" aria-hidden="true" />
      <span className="monitor-port monitor-port-source monitor-outlet-port" data-flow-start="files" aria-hidden="true" />
    </button>
    <button type="button" data-flow-row="reports" data-brand="teal" onClick={() => onOpen('reports')}>
      <FileText aria-hidden="true" />{reportsLabel}
      <ArrowDownRight size={13} className="monitor-outlet-jump" aria-hidden="true" />
      <span className="monitor-port monitor-port-source monitor-outlet-port" data-flow-start="reports" aria-hidden="true" />
    </button>
  </div>;
}
