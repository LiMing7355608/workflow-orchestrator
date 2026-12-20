import type { WorkflowRunDetail, WorkflowRunSummary } from '../types/workflow';
import { latestFailedNode } from './failure-location';

type Cue = {
  title: string; detail: string; link: string;
  target: 'node' | 'plan' | 'events' | 'monitor' | 'supervisor'; nodeId?: string;
  tone: 'normal' | 'warning' | 'danger' | 'done';
};

export function runCue(run: Pick<WorkflowRunDetail, 'status' | 'nodes' | 'planDraft' | 'planFailure' | 'recoveryIssue' | 'supervisorAwaitingConfirmation'>): Cue {
  const { nodes, status } = run;
  if (run.recoveryIssue) {
    if (run.recoveryIssue.kind === 'inconsistent-completion') {
      return { title: '恢复待核验', detail: `第 ${run.recoveryIssue.eventNumber} 条运行事件标记为完成，但任务记录不完整。历史可读，不能继续或重跑。`,
        link: '查看已保存事件', target: 'events', tone: 'warning' };
    }
    const { shard, line, kind } = run.recoveryIssue;
    const problem = kind === 'truncated-tail' ? '末尾记录截断' : kind === 'foreign-run' ? '记录不属于此运行' : '存在无效记录';
    return { title: '恢复待核验', detail: `${shard} 第 ${line} 行${problem}。历史可读，不能继续或重跑。`,
      link: '查看已保存事件', target: 'events', tone: 'warning' };
  }
  const paused = status === 'paused';
  if (paused) return { title: '运行已暂停', detail: '先看停止前的记录；需要恢复时使用顶部的「继续」。', link: '看停止记录', target: 'events', tone: 'warning' };
  if (status === 'completed') return { title: '运行已结束', detail: '运行结束不代表所有验收均已实测。', link: '查看交付', target: 'plan', tone: 'done' };
  if (run.supervisorAwaitingConfirmation && status === 'waiting_for_boss') return { title:'待确认完成', detail:'当前交付已就绪。你可以核对这一版，或追加任务并保留旧版。', link:'查看交付版本', target:'supervisor', tone:'warning' };
  const approval = nodes.find(n => n.status === 'waiting_approval');
  if (approval) return { title: '需要你的决定', detail: approval.title, link: '查看审批节点', target: 'node', nodeId: approval.id, tone: 'warning' };
  const failed = latestFailedNode(nodes);
  if (failed) return { title: '最近失败', detail: failed.title, link: '查看失败原因', target: 'node', nodeId: failed.id, tone: 'danger' };
  if (status === 'failed' || (!nodes.length && run.planFailure)) return { title: '拆解未完成', detail: run.planFailure?.message || '先查看事件，再决定是否重新拆解。', link: '看拆解记录', target: 'events', tone: 'danger' };
  if (!nodes.length && run.planDraft) return { title: '任务草案待核对', detail: '核对交付物、依赖与验收条件后再启动执行。', link: '核对草案', target: 'plan', tone: 'warning' };
  if (!nodes.length) return { title: '正在准备任务图', detail: '可查看规划过程，无需停留在对话窗口。', link: '看规划过程', target: 'events', tone: 'normal' };
  const running = nodes.filter(n => n.status === 'running');
  if (running.length) return { title: running.length + ' 个节点执行中', detail: running.map(n => n.title).join('、'), link: '看 Agent 监控', target: 'monitor', tone: 'normal' };
  return { title: '查看任务依赖', detail: '从任务拆解查看哪个节点已就绪，哪个仍在等待上游。', link: '查看拆解', target: 'plan', tone: 'normal' };
}

// A manual pause is an intentional state, not a request for attention.
export function priorityRun(runs: WorkflowRunSummary[]) {
  const rank = (run: WorkflowRunSummary) => run.status === 'waiting_for_boss' ? 0 : run.status === 'failed' ? 1 :
    run.planDraft && run.nodeCount === 0 && run.status === 'draft' ? 2 : 3;
  return runs.filter(run => rank(run) < 3).sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt))[0];
}
