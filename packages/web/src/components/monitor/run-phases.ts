import { displayNodeStatus } from '../../lib/workflow-meta';
import type { WorkflowNode, WorkflowRunDetail } from '../../types/workflow';

type Phase = {
  id: 'plan' | 'build' | 'verify' | 'delivery';
  label: string;
  state: 'queued' | 'running' | 'done' | 'attention';
  status: string;
  detail: string;
  nodeId?: string;
};

const statusOf = (node: WorkflowNode) => displayNodeStatus(node);
const isBlocked = (node: WorkflowNode) => ['failed', 'interrupted', 'waiting_approval'].includes(statusOf(node));

/** UI projection only. Distinguishes observed Git inputs, approval and saved outputs; never schedules work. */
export function buildRunPhases(run: WorkflowRunDetail): [Phase, Phase, Phase, Phase] {
  const nodes = run.nodes;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const build = nodes.filter(node => node.type === 'implement');
  const implementationCount = build.filter(node => node.status === 'completed').length;
  const inProgress = build.filter(node => node.status === 'running');
  const buildGate = build.find(isBlocked);
  const reviews = nodes.filter(node => node.type === 'review');
  const approved = nodes.filter(node => node.type === 'approval' && node.action !== 'merge');
  const approvalsWaiting = approved.filter(node => statusOf(node) === 'waiting_approval');
  const reviewDone = reviews.filter(node => node.status === 'completed');
  const stale = reviewDone.find(node => node.verifiedInputs?.some(input => byId.get(input.nodeId)?.publishedCommit !== input.commit));
  const reviewGate = reviews.find(isBlocked);
  const runningReview = reviews.find(node => node.status === 'running');
  const approvalGate = approved.find(isBlocked);
  const currentApproval = approvalsWaiting[0];
  const checks = [...reviews, ...approved];
  const verified = checks.filter(node => node.status === 'completed').length;
  const verifyStatus = !checks.length ? (nodes.length ? '任务图未配置核验' : '等待任务图')
    : stale ? '提交已变更 · 待复核'
      : currentApproval ? '等待人工审批'
      : reviewGate || approvalGate ? '核验待处理'
      : runningReview ? '审查进行中'
      : verified === checks.length ? '核验节点已完成' : '等待上游完成';
  const delivery = nodes.filter(node => node.action === 'merge');
  const saved = delivery.find(node => node.status === 'completed' && node.delivery);
  const deliveryGate = delivery.find(isBlocked);
  const packing = delivery.find(node => node.status === 'running');
  return [
    { id: 'plan', label: '任务方案', state: nodes.length ? 'done' : run.planFailure || run.planDraft ? 'attention' : 'queued',
      status: nodes.length ? '任务图已确认' : run.planFailure ? '拆解未通过' : run.planDraft ? '草案待确认' : '等待任务图',
      detail: nodes.length ? nodes.length + ' 个节点 · ' + run.specVersion : '' },
    { id: 'build', label: '并行实现', state: inProgress.length ? 'running' : buildGate ? 'attention'
        : build.length && implementationCount === build.length ? 'done' : 'queued',
      status: build.length ? implementationCount + ' / ' + build.length + ' 个实现已完成' : '尚未派发实现',
      detail: inProgress.length ? inProgress.length + ' 个节点执行中' : buildGate ? '有节点需要处理' : '',
      nodeId: (buildGate ?? inProgress[0] ?? build[0])?.id },
    { id: 'verify', label: '审查与审批', state: stale || approvalGate || reviewGate ? 'attention'
        : runningReview ? 'running' : checks.length && verified === checks.length ? 'done' : 'queued',
      status: verifyStatus, detail: checks.length ? [reviews.length && reviews.length + ' 个审查', approved.length && approved.length + ' 个人工审批'].filter(Boolean).join(' · ') : '',
      nodeId: (stale ?? currentApproval ?? reviewGate ?? approvalGate ?? runningReview ?? reviews[0] ?? approved[0])?.id },
    { id: 'delivery', label: '集成交付', state: saved ? 'done' : deliveryGate ? 'attention' : packing ? 'running' : 'queued',
      status: saved ? '成品已落盘' : deliveryGate ? '交付待处理' : packing ? '集成运行中'
        : !delivery.length && nodes.length ? '任务图未配置交付' : '成品尚未落盘',
      detail: saved ? saved.delivery!.fileCount + ' 个文件' : '',
      nodeId: (saved ?? deliveryGate ?? packing ?? delivery[0])?.id },
  ];
}
