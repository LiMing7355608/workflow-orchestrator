import { RoundedSelect } from '../ui/RoundedSelect';
import { ArrowRight, Check, FileCheck2, GitBranch } from 'lucide-react';
import { useState } from 'react';
import type { FocusedMeetingReview, MeetingTask, MeetingView } from '../../types/operations';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { ReadableReply } from '../ui/ReadableReply';
import { PanelHeading } from '../ui/Workspace';

export const phaseTitles: Record<FocusedMeetingReview['phase'], string> = {
  independent: '独立评审', issues: '关键争议', revision: '方案修订', verification: '差异复验', delivered: '交付判定',
};

export function FocusedReviewPanel({ room, onAdjudicate }: { room: MeetingView; onAdjudicate?: () => void }) {
  const [choice, setChoice] = useState('');
  const history = room.focusedHistory ?? [];
  const current = room.focused!;
  const review = history.find((item) => String(item.number) === choice) ?? current;
  const stages = Object.keys(phaseTitles) as Array<keyof typeof phaseTitles>;
  const phase = stages.indexOf(review.phase);
  const unresolved = new Set(review.openIssueIds);
  const issues = [...(review.issues ?? [])].sort((a,b) => Number(unresolved.has(b.id)) - Number(unresolved.has(a.id)));
  const pendingCritical = issues.filter((issue) => unresolved.has(issue.id) && issue.impact !== 'minor').length;
  const reviewers = (review.reviews ?? []).filter((item) => item.approach).length;
  return <Card className="overflow-hidden" aria-label="提案与复核">
    <div className="studio-panel-padded">
      <PanelHeading title="复核依据" detail={reviewers + ' / ' + (review.reviewers ?? room.roles).length + ' 位角色已完成独立评审'}
        actions={history.length > 0 && <RoundedSelect aria-label="研判记录" className="studio-control studio-control-small"
          value={choice} onChange={(event) => setChoice(event.target.value)}>
          <option value="">当前研判</option>
          {[...history].reverse().map((item) => <option key={item.number} value={item.number}>研判 {item.number}</option>)}
        </RoundedSelect>} />
    </div>
    <ol className="meeting-phase-track" aria-label="会议研判阶段">
      {stages.map((item, index) => <li key={item} aria-current={index === phase ? 'step' : undefined}
        data-past={index < phase}>
        <span className="meeting-phase-mark" aria-hidden="true">{index < phase ? <Check size={12} /> : index + 1}</span>{phaseTitles[item]}
      </li>)}
    </ol>
    <div className="studio-panel-padded space-y-3">
      {review.outcome && <div className="flex flex-wrap items-center gap-2">
        <Badge dot tone={review.outcome === 'converged' ? 'green' : 'amber'}>{review.outcome === 'converged' ? '可交接 PM' : '有条件交付'}</Badge>
        <span className="text-xs text-muted">{pendingCritical} 项关键待确认 · {unresolved.size - pendingCritical} 项一般核对 · {review.checks.filter(c=>c.by!=='主持人').length} 项差异复验 · {review.checks.filter(c=>c.by==='主持人').length} 项主持裁定</span>
        {onAdjudicate && room.needsAdjudication && review === current && <Button variant="secondary" size="sm" onClick={onAdjudicate}>打开人工裁决</Button>}
      </div>}
      {(review.warnings ?? []).map((warning) => <p key={warning} className="text-xs text-warning">{warning}</p>)}
      {issues.length === 0 ? <p className="text-xs text-muted">{review.issues ? '独立评审未提出结构化争议。' : '争议将根据独立评审归并。'}</p> :
        <div className="divide-y divide-line rounded-studio border border-line">
          {issues.map((issue) => {
            const record = review.investigations.find((item) => item.issueId === issue.id);
            const check = review.checks.find((item) => item.issueId === issue.id);
            const state = review.outcome ? unresolved.has(issue.id) ? '待确认' : '已核对' : '研判中';
            return <details key={issue.id} className="px-3 py-2">
              <summary className="cursor-pointer break-words text-xs font-medium text-ink">
                <span className="mr-2 font-mono text-muted">{issue.id}</span>{issue.title}
                <Badge className="ml-2" tone={state === '待确认' ? 'amber' : state === '已核对' ? 'green' : 'neutral'}>{state}</Badge>
              </summary>
              <div className="mt-2 space-y-2 text-xs">
                <ReadableReply text={issue.question} />
                <ul className="space-y-1 text-muted">{issue.sources.map((source, index) => <li key={index}>{source.author} · {source.criterion}</li>)}</ul>
                {issue.input && <ReadableReply text={'**人工裁决** ' + issue.input} />}
                {record && <ReadableReply text={'**' + record.by + '核查** ' + record.analysis + '\n\n**建议修订** ' + record.revision} />}
                {check && <ReadableReply text={'**' + check.by + (check.by==='主持人'?'裁定** ':'差异复验** ') + check.explanation} />}
              </div>
            </details>;
          })}
        </div>}
    </div>
  </Card>;
}

export function MeetingTaskPlan({ tasks, review }: { tasks: MeetingTask[]; review: FocusedMeetingReview }) {
  const [selected, setSelected] = useState<string>();
  const titles = new Map(tasks.map(({ id, title }) => [id, title]));
  const open = new Set(review.openIssueIds);
  const gates = new Set(review.issues?.filter(({ id, impact }) => impact !== 'minor' && open.has(id)).map(({ id }) => id));
  return <section aria-label="开发任务拆解" className="space-y-2 rounded-studio border border-line bg-surface p-3">
    <PanelHeading title={<span className="flex items-center gap-2"><GitBranch aria-hidden="true" className="size-4 text-accent" />开发任务与依赖</span>}
      detail={tasks.length + ' 项任务 · 展开查看实现步骤与验收'} />
    <div className="divide-y divide-line">
      {tasks.map((task) => {
        const conditional = task.state === 'conditional' || task.issueIds.some((id) => gates.has(id));
        const checkDuringAcceptance = !conditional && task.issueIds.some((id) => open.has(id));
        const expanded = selected === task.id;
        return <section key={task.id} className="min-w-0 py-2" id={'meeting-task-' + task.id}>
          <button type="button" aria-expanded={expanded} aria-controls={'meeting-task-body-' + task.id}
            onClick={() => setSelected(expanded ? undefined : task.id)} className="flex w-full flex-wrap items-center gap-2 rounded-md p-1 text-left text-xs hover:bg-subtle">
            <span className="font-mono text-muted">{task.id}</span>
            <span className="min-w-0 flex-1 font-semibold text-ink [overflow-wrap:anywhere]">{task.title}</span>
            <Badge tone={conditional ? 'amber' : 'neutral'}>{conditional ? '待确认' : task.stage}</Badge>
          </button>
          <div className="flex flex-wrap items-center gap-1 px-1 text-[11px] text-muted">
            <span>{task.owner}</span>
            {checkDuringAcceptance && <span className="rounded-md bg-subtle px-1.5 py-0.5">随验收核对</span>}
            {task.dependsOn.map((id) => <button key={id} type="button" onClick={() => {
              setSelected(id);
              document.getElementById('meeting-task-' + id)?.scrollIntoView({ block: 'nearest' });
            }} className="inline-flex items-center gap-1.5 rounded-md bg-subtle px-2 py-1 text-accent" title={titles.get(id)}>
              <ArrowRight aria-hidden="true" className="size-3 shrink-0" />上游 {id} · {titles.get(id)}
            </button>)}
          </div>
          <div id={'meeting-task-body-' + task.id} hidden={!expanded} className="space-y-2 px-1 py-2 text-xs text-muted">
            <ReadableReply text={task.objective} />
            <ol className="list-decimal space-y-1 pl-4">{task.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
            <p><strong>计划产物</strong> · {task.artifacts.join('、')}</p>
            <div className="space-y-1.5 rounded-md bg-subtle p-2">
              {task.acceptance.map((check, index) => <div key={index} className="flex items-start gap-1.5">
                <FileCheck2 aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-accent" />
                <p><strong>操作</strong> {check.procedure}<br /><strong>预期</strong> {check.expected}</p>
              </div>)}
            </div>
          </div>
        </section>;
      })}
    </div>
  </section>;
}
