import { Bookmark, ChevronRight, GitBranch, MoreHorizontal } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { saveWorkflowTemplate, startRunIteration, type WorkflowTemplateSummary } from '../../lib/api';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Button } from '../ui/Button';

type Action = 'iterate' | 'template';

type Baseline = { commit?: string; revision?: string };
export function iterationBaseline(run: WorkflowRunDetail): Baseline | undefined {
  if (run.status !== 'completed' || run.recoveryIssue) return;
  const latest = run.nodes.filter(n=>n.action==='merge' && n.finishedAt && !n.failureReason && (n.integrationCommit || n.mergedBranch))
    .sort((a,b)=>b.finishedAt!.localeCompare(a.finishedAt!))[0];
  if (!latest) return;
  // Legacy Git journals may only record the merge branch. The existing server
  // must resolve the parent run's integration ref, never replace it with HEAD.
  return {commit:latest.integrationCommit,revision:latest.delivery?.revision};
}

export function RunCompletionActions({ run, entryOnly=false }: { run: WorkflowRunDetail; entryOnly?:boolean }) {
  const [baseline,setBaseline]=useState<Baseline>();
  const [action, setAction] = useState<Action>();
  const [requirements, setRequirements] = useState('');
  const [name, setName] = useState(run.title.slice(0, 80));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<WorkflowTemplateSummary>();
  const trigger = useRef<HTMLButtonElement>(null);
  const opener=useRef<HTMLElement|null>(null);
  const popover = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const menuId = useId();
  const titleId = useId();
  const navigate = useNavigate();
  const completed = run.status === 'completed';
  const iterating = action === 'iterate';

  useEffect(() => {
    const el = dialog.current;
    if (action && el && !el.open) el.showModal();
    if (!action && el?.open) { el.close(); opener.current?.focus({preventScroll:true}); }
  }, [action]);

  function open(next: Action) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    popover.current?.hidePopover();
    if(next==='iterate')setBaseline(iterationBaseline(run));
    setError('');
    setAction(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !completed || !action || (iterating && !baseline) || !(iterating ? requirements.trim() : name.trim())) return;
    setBusy(true);
    setError('');
    try {
      if (iterating) {
        const next = await startRunIteration(run.id, requirements.trim(),baseline?.commit);
        navigate('/runs/' + encodeURIComponent(next.id));
      } else {
        setSaved(await saveWorkflowTemplate(run.id, name.trim()));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : (iterating ? '未能创建迭代' : '未能保存模板'));
    } finally {
      setBusy(false);
    }
  }

  return <>
    {completed && <button type="button" className="run-focus-action inline-flex items-center gap-1.5" data-next-round
      onClick={()=>open('iterate')}><GitBranch size={14} aria-hidden="true"/>开始下一轮</button>}
    {!entryOnly && <><button ref={trigger} type="button" className="run-focus-more" aria-label="更多运行操作" aria-controls={menuId}
      title="更多运行操作" onClick={() => {
        const el = popover.current;
        if (!el || !trigger.current) return;
        if (el.matches(':popover-open')) { el.hidePopover(); return; }
        const rect = trigger.current.getBoundingClientRect();
        el.style.top = (rect.bottom + 6) + 'px';
        el.style.right = Math.max(8, document.documentElement.clientWidth - rect.right) + 'px';
        el.showPopover();
        el.querySelector<HTMLElement>('button, a')?.focus();
      }}><MoreHorizontal className="size-4" aria-hidden="true" /></button>
    <div ref={popover} id={menuId} {...{ popover: 'auto' }} className="run-completion-popover" role="group" aria-label="更多运行操作"
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); popover.current?.hidePopover(); trigger.current?.focus(); } }}>
      {completed && <>
        <button type="button" onClick={() => open('iterate')}><GitBranch className="size-4" aria-hidden="true" />基于交付迭代</button>
        <button type="button" onClick={() => open('template')}><Bookmark className="size-4" aria-hidden="true" />另存为工作流模板</button>
      </>}
      {run.iteration && <div className="run-completion-lineage">
        <Link to={'/runs/' + encodeURIComponent(run.iteration.parentRunId)} onClick={() => popover.current?.hidePopover()}>
          第 {run.iteration.generation} 代 · 查看上一版 <ChevronRight className="size-3" aria-hidden="true" />
        </Link>
        <span>基线 {run.iteration.baseCommit.slice(0, 12)}</span>
      </div>}
    </div></>}
    <dialog ref={dialog} className="studio-dialog run-completion-dialog" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); if (!busy) setAction(undefined); }}>
      <h2 id={titleId}>{iterating ? '开始下一轮' : '另存为工作流模板'}</h2>
      {action === 'template' && saved ? <>
        <p role="status">已保存「{saved.name}」。</p>
        <div className="studio-actions justify-end">
          <Button type="button" variant="secondary" autoFocus onClick={() => setAction(undefined)}>关闭</Button>
          <Link className="run-completion-template-link" to={'/new?template=' + encodeURIComponent(saved.id)}>用模板新建</Link>
        </div>
      </> : <form onSubmit={submit}>
        <p>{iterating ? '沿用本轮的项目目录、PM、执行与审查 Agent、模型和并发设置。新需求会生成独立草案，核对后再开工；原记录不变。' :
          '在本机保存任务、依赖和验收条件，不包含项目目录、对话、产物或审批结论。'}</p>
        {iterating && <div className="rounded-lg border border-line p-2 text-xs">
          <p>上一轮：{run.title} · <code>{run.id}</code></p>
          {baseline ? <p>交付基线：{baseline.revision && <>{baseline.revision} · </>}
            {baseline.commit?<code title={baseline.commit}>{baseline.commit}</code>:'旧版记录，创建时核对上一轮的 Git 集成引用'}</p> :
            <p role="alert">本轮没有可核验的 Git 集成交付，不能从它创建下一轮。</p>}
        </div>}
        {iterating && run.artifactGate && <p>下一版沿用已冻结的交付验收规则，方便对照回归结果。</p>}
        {iterating ? <label>新版本需求
          <textarea autoFocus rows={4} required value={requirements} onChange={(event) => setRequirements(event.target.value)}
            placeholder="例如：保留已有筛选，在结果表增加 CSV 导出。" />
        </label> : <label>模板名称
          <input autoFocus required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        </label>}
        {error && <p role="alert" className="text-danger">{error}</p>}
        <div className="studio-actions justify-end">
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setAction(undefined)}>取消</Button>
          <Button type="submit" disabled={busy || (iterating && !baseline) || !(iterating ? requirements.trim() : name.trim())}>
            {iterating ? (busy ? '正在创建…' : '创建下一轮草案') : (busy ? '正在保存…' : '保存模板')}
          </Button>
        </div>
      </form>}
    </dialog>
  </>;
}
