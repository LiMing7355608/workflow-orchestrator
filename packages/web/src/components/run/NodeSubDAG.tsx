import { GitCommit, GitMerge, GitPullRequest, Bot, CheckCircle2, ShieldAlert, FileCode, Play, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { decideApproval } from '../../lib/api'; // 🚨 引入你队友写的真实 API

export function NodeSubDAG({ node, runId, onRunChanged }: { node: any, runId: string, onRunChanged?: () => void }) {
  if (!node) return null;
  const safeNode = node as any;
  const [busy, setBusy] = useState<'approve' | 'reject' | 'handoff' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const agentName = node.agent || '执行器';
  const title = node.title || '当前任务';
  const status = node.status || 'pending';
  
  const isCompleted = status === 'completed' || status === 'done';
  const isWaitingApproval = status === 'waiting_approval';
  const isRunning = status === 'running' || status === 'retry';
  
  const fileCount = node?.files?.length || 0;
  const attemptCount = node?.attempts || 1;

  // 真实的审批动作触发
  async function handleDecision(decision: 'approve' | 'reject' | 'handoff') {
    setBusy(decision);
    setError(null);
    try {
      // 这里直接调用队友的 API，传一个默认的审批人和理由
      const result = await decideApproval(runId, node.id, {
        decision,
        actor: '当前负责人',
        reason: decision === 'reject' ? '在 DAG 图中直接驳回' : '在 DAG 图中直接批准',
      });
      
      if (!result.ok) {
        setError(result.message);
      } else {
        onRunChanged?.(); // 成功后通知外层刷新
      }
    } catch (e: any) {
      setError(e.message || '请求失败');
    } finally {
      setBusy(null);
    }
  }

  const stepStartText = `分配至 ${agentName}`;
  
  const leftBranchText = `${title} · 任务执行`;
  const leftSubText = isCompleted 
    ? `完成 (尝试 ${attemptCount} 次)` 
    : isRunning ? '执行中...' : '等待调度';

  let rightBranchText = '状态记录';
  let rightSubText = '暂无变化';
  
  if (isWaitingApproval) {
    rightBranchText = '人工介入审批 (点击决策)';
  } else if (fileCount > 0) {
    rightBranchText = '产物生成与校验';
    rightSubText = `产出 ${fileCount} 个文件`;
  } else if (isCompleted) {
    rightBranchText = '基础环境准备';
    rightSubText = '无需文件变更';
  }

  const finalText = isCompleted 
    ? `合并输出 ${fileCount} 个产物` 
    : isWaitingApproval ? '等待审批推进' : '等待任务汇聚';

  return (
    <div className="mt-3 rounded-lg border border-line bg-subtle/10 p-4">
      <div className="mb-4 flex items-center gap-2 text-xs font-medium text-ink">
        <GitMerge className="size-3.5 text-accent" />
        节点内部执行依赖图 (Internal Sub-DAG)
      </div>

      <div className="relative flex flex-col items-center justify-center space-y-4 py-2">
        <div className="relative z-10 flex items-center gap-2 rounded-md border border-line bg-surface px-4 py-2 shadow-sm">
          <Bot className="size-3.5 text-muted" />
          <span className="text-[11px] font-medium text-ink">{stepStartText}</span>
        </div>

        <div className="absolute top-[36px] h-6 w-px bg-accent/40"></div>

        <div className="relative z-10 flex items-center gap-8">
          <div className="flex flex-col items-center space-y-2">
            <div className="rounded-md border border-accent/30 bg-accent-soft/50 px-4 py-2 shadow-sm">
              <span className="text-[11px] font-medium text-accent">{leftBranchText}</span>
            </div>
            <div className="h-6 w-px bg-accent/40"></div>
            <div className="rounded-md border border-line bg-surface px-4 py-2 shadow-sm">
              <span className="text-[11px] text-muted">{leftSubText}</span>
            </div>
          </div>
          
          <svg className="absolute -top-3 left-1/2 -translate-x-1/2 h-12 w-32 pointer-events-none -z-10">
            <path d="M 64 0 L 64 16 L 16 16" fill="none" className="stroke-accent/40" strokeWidth="1.5" strokeDasharray="4 4" />
            <path d="M 64 0 L 64 16 L 112 16" fill="none" className="stroke-accent/40" strokeWidth="1.5" strokeDasharray="4 4" />
          </svg>

          <div className="flex flex-col items-center space-y-2">
            <div className={`rounded-md border px-4 py-2 shadow-sm transition-all
              ${isWaitingApproval ? 'border-warning shadow-warning/20 bg-warning-soft/20' : 'border-warning/30 bg-warning-soft/50'}
            `}>
              <span className="text-[11px] font-medium text-warning">{rightBranchText}</span>
            </div>
            <div className="h-6 w-px bg-warning/40"></div>
            
            {/* 🚨 真实的交互按钮组！ */}
            {isWaitingApproval ? (
              <div className="flex flex-col items-center gap-1.5 p-2 rounded-md border border-warning/30 bg-surface shadow-sm">
                <span className="text-[10px] text-muted">审批操作</span>
                <div className="flex items-center gap-1">
                  <button 
                    onClick={() => handleDecision('approve')} 
                    disabled={busy !== null}
                    className="px-2 py-1 text-[10px] font-medium bg-success-soft text-success border border-success/30 rounded hover:bg-success/20 transition-colors"
                  >
                    {busy === 'approve' ? <Loader2 className="size-3 animate-spin" /> : '批准'}
                  </button>
                  <button 
                    onClick={() => handleDecision('reject')} 
                    disabled={busy !== null}
                    className="px-2 py-1 text-[10px] font-medium bg-danger-soft text-danger border border-danger/30 rounded hover:bg-danger/20 transition-colors"
                  >
                    {busy === 'reject' ? <Loader2 className="size-3 animate-spin" /> : '驳回'}
                  </button>
                  <button 
                    onClick={() => handleDecision('handoff')} 
                    disabled={busy !== null}
                    className="px-2 py-1 text-[10px] font-medium bg-subtle text-muted border border-line rounded hover:bg-line/50 transition-colors"
                  >
                    转交
                  </button>
                </div>
                {error && <span className="text-[9px] text-danger mt-1">{error}</span>}
              </div>
            ) : (
              <div className="rounded-md border border-line bg-surface px-4 py-2 shadow-sm">
                <span className="text-[11px] text-muted">{rightSubText}</span>
              </div>
            )}
          </div>
        </div>

        <div className="absolute bottom-[36px] h-6 w-px bg-accent/40"></div>

        <div className="relative z-10 flex items-center gap-2 rounded-md border border-success/30 bg-success-soft/50 px-4 py-2 shadow-sm mt-2">
          {isCompleted ? <CheckCircle2 className="size-3.5 text-success" /> : isWaitingApproval ? <ShieldAlert className="size-3.5 text-warning" /> : <GitPullRequest className="size-3.5 text-success" />}
          <span className="text-[11px] font-medium text-success">{finalText}</span>
        </div>
      </div>
    </div>
  );
}