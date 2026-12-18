import type { AgentInterval } from '../types/operations';
import type { WorkflowEvent } from '../types/workflow';

const lifecycle = {
  running: '调用中',
  completed: '调用已返回',
  failed: '调用失败',
  interrupted: '调用中断',
} satisfies Record<AgentInterval['status'], string>;

const phases = {
  cli_working: '客户端报告正在处理',
  cli_started: '已启动',
  cli_waiting_result: '等待结果',
  cli_quiet: '暂未收到新输出',
  cli_active: '收到进程活动',
} satisfies Record<NonNullable<WorkflowEvent['processPhase']>, string>;

/** The same projection for every CLI and transport. Process signals are not task progress. */
export function callObservation(
  call: Pick<AgentInterval, 'status' | 'finishedAt' | 'diagnostic'>,
  events: readonly WorkflowEvent[],
  live: boolean,
) {
  let status = lifecycle[call.status];
  if (call.status === 'running') {
    if (call.finishedAt) status = '结束状态未确认';
    else if (!live) status = '上次记录：调用中';
  } else if (call.status === 'failed' && call.diagnostic?.kind === 'timeout') {
    status = '调用超时';
  }
  const realProgress = (event: WorkflowEvent) =>
    ((event.kind === 'text' || event.kind === 'summary') && Boolean(event.message.trim())) ||
    (event.kind === 'tool' && Boolean(event.toolPhase));
  const progress = events.filter(realProgress);
  const latestProcess = events.filter((event) => event.kind === 'status' && event.processPhase).at(-1);
  return {
    status,
    firstProgress: progress[0]?.at,
    lastProgress: progress.at(-1)?.at,
    process: latestProcess?.processPhase ? { label: phases[latestProcess.processPhase], at: latestProcess.at } : undefined,
  };
}
