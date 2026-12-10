import { useMemo } from 'react';
import { deriveBoard } from '../../lib/board';
import { cn } from '../../lib/cn';
import type { WorkflowRunDetail } from '../../types/workflow';
import { BoardCard } from './BoardCard';

interface RunBoardProps {
  run: WorkflowRunDetail;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
}

export function RunBoard({
  run,
  selectedNodeId,
  onSelectNode,
}: RunBoardProps) {
  const columns = useMemo(() => deriveBoard(run), [run]);

  return (
    <div className="run-board-surface workspace-scroll h-full p-3 sm:p-4" role="region" aria-label="任务泳道滚动区域" tabIndex={0}>
      <header className="mb-3"><h2 className="text-base font-semibold tracking-tight text-ink">任务泳道</h2>
        <p className="mt-0.5 text-xs text-muted">按当前环节查看实现任务；选择卡片，打开对应节点的记录。</p>
      </header>
      <div className="run-lanes">
        {columns.map((column) => (
          <section
            key={column.key}
            className="run-lane flex flex-col" data-attention={column.key === 'needs_you' && column.cards.length > 0}
          >
            <div className="border-b border-line px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span
                  className={cn('h-1.5 w-1.5 rounded-full', column.dot)}
                />
                <h3 className="text-xs font-semibold text-ink">
                  {column.title}
                </h3>
                <span className="run-lane-count ml-auto">
                  {column.cards.length}
                </span>
              </div>
              <p className="mt-1 text-[10px] text-passive">
                {column.description}
              </p>
            </div>

            <div className="flex-1 space-y-2 p-2">
              {column.cards.length > 0 ? (
                column.cards.map((card) => {
                  const chainIds = [
                    card.implement.id,
                    card.review?.id,
                    card.approval?.id,
                  ].filter((id): id is string => Boolean(id));

                  return (
                    <BoardCard
                      key={card.id}
                      card={card}
                      selected={
                        selectedNodeId
                          ? chainIds.includes(selectedNodeId)
                          : false
                      }
                      onSelect={onSelectNode}
                    />
                  );
                })
              ) : (
                <div className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-[10px] text-passive">
                  {column.key === 'needs_you' ? '暂无待你审批的任务' : '暂无此阶段任务'}
                </div>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
