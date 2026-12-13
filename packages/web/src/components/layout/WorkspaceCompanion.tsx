import { useContext } from 'react';
import { Link } from 'react-router-dom';
import { RunListContext } from '../../lib/run-list-source';
import type { WorkflowRunSummary } from '../../types/workflow';
import { AgentMood } from '../agents/AgentMood';
import { InboxContext } from '../home/WorkbenchInbox';
import './workspace-companion.css';

const moods = {
  running: 'running', completed: 'completed', failed: 'failed',
  waiting_for_boss: 'waiting', draft: 'pending', paused: 'interrupted',
} as const;

type Mood = typeof moods[keyof typeof moods] | 'idle';

function Face({ mood }: { mood: Mood }) {
  return <span className="companion-face" aria-hidden="true">
    <AgentMood state={mood} />
  </span>;
}

export function WorkspaceCompanion() {
  const list = useContext(RunListContext);
  const inbox = useContext(InboxContext);
  if (!list) return null;
  // Never animate an offline snapshot, demo run or incomplete recovery as live work.
  const active = list.source === 'live' ? list.runs.filter(run => run.status === 'running' && !run.recoveryIssue) : [];
  if (active.length) {
    const target = active.length === 1 ? '/runs/' + encodeURIComponent(active[0]!.id) + '?view=monitor' : '/runs?status=running';
    const label = active.length === 1 ? '查看 Agent 监控：' + active[0]!.title : '查看 ' + active.length + ' 个正在运行的工作流';
    return <Link className="workspace-companion" to={target} aria-label={label} title={label}>
      <Face mood="running" /><span className="companion-count">{active.length} 运行中</span>
    </Link>;
  }
  if (list.source === 'live' && inbox?.data.ready && inbox.data.entries.length) {
    const label = '查看 ' + inbox.data.entries.length + ' 项待处理事项';
    return <button className="workspace-companion" type="button" aria-label={label} title={label}
      aria-haspopup="dialog" onClick={inbox.open}>
      <Face mood="waiting" /><span className="companion-count">{inbox.data.entries.length} 待处理</span>
    </button>;
  }
  const label = list.source === 'offline' ? '本地服务未连接，查看运行记录' : '查看运行记录';
  return <Link className="workspace-companion" to={list.path('/runs')} aria-label={label} title={label}>
    <Face mood={list.source === 'offline' ? 'interrupted' : 'idle'} />
  </Link>;
}

export function RunCompanion({ run, monitor, onOpen }: {
  run: WorkflowRunSummary; monitor: boolean; onOpen: () => void;
}) {
  const label = monitor ? '打开本次事件流' : '打开本次 Agent 监控';
  return <button className="workspace-companion" type="button" onClick={onOpen} title={label} aria-label={label}>
    <Face mood={run.recoveryIssue ? 'interrupted' : moods[run.status]} />
  </button>;
}
