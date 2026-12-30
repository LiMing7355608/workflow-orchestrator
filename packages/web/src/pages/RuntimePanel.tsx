import { AppWindow, ArrowDownToLine, Box, Cable, ExternalLink, Play, RefreshCw, RotateCcw, ShieldCheck, Sparkles, Square, Terminal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RunVersionBadge } from '../components/run/RunVersionBadge';
import { Badge, type BadgeTone } from '../components/ui/Badge';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Notice } from '../components/ui/Workspace';
import { controlRuntime, mayLaunch, previewUrl, readRuntime, repairDraft, runtimeKinds,
  type AppRuntime, type RuntimeAction, type RuntimeState } from '../lib/app-runtime';
import { startRunIteration } from '../lib/api';
import type { RepairDraft } from '../lib/app-runtime';
import { useLiveSnapshot } from '../lib/use-live-snapshot';
import { useLiveRefresh } from '../lib/use-api';
import { DeliveryActionsCard } from './DeliveryActionsCard';

const phases: Record<RuntimeState, [string, BadgeTone]> = {
  idle: ['待启动', 'neutral'], starting: ['启动中', 'blue'], running: ['运行中', 'green'],
  failed: ['启动异常', 'red'], stopping: ['停止中', 'amber'], stopped: ['已停止', 'neutral'],
};
const logTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false });

function diagnostic(source: string) {
  return source === 'stderr' || source === 'error' || source.endsWith(' · stderr');
}

function Console({ logs }: { logs: AppRuntime['logs'] }) {
  const viewport = useRef<HTMLDivElement>(null);
  // The server rotates the log window. Pausing scroll alone would still replace
  // the lines being read. Hold just this session's visible snapshot until resumed.
  const [held, setHeld] = useState<AppRuntime['logs']>();
  const [stderrOnly, setStderrOnly] = useState(false);
  const shown = held ?? logs;
  const stderr = shown.filter(line => diagnostic(line.source));
  const rows = stderrOnly ? stderr : shown;
  useEffect(() => {
    const el = viewport.current;
    if (el && !held) el.scrollTop = el.scrollHeight;
  }, [logs, held, stderrOnly]);
  return <section className="app-console" aria-label="运行控制台" data-preview-console="">
    <header>
      <h3><Terminal className="size-4" aria-hidden="true" />运行控制台</h3>
      <div className="app-console-tools">
        <button type="button" aria-pressed={stderrOnly} title="只看标准错误流。部分工具也在这里输出进度，不一定是失败。"
          onClick={() => setStderrOnly(value => !value)}>标准错误流 · {stderr.length}</button>
        <button type="button" aria-pressed={!held} onClick={() => setHeld(held ? undefined : logs)}>
          <ArrowDownToLine className="size-3.5" aria-hidden="true" />{held ? '回到最新' : '跟随最新'}
        </button>
      </div>
    </header>
    <div className="app-console-log" ref={viewport} tabIndex={0} role="log" aria-label="最近的启动日志" aria-live="off"
      onScroll={event => {
        const el = event.currentTarget;
        if (el.scrollTop + el.clientHeight < el.scrollHeight - 8) setHeld(current => current ?? logs);
      }}>
      {!rows.length ? <p>{stderrOnly ? '当前记录没有标准错误流输出。' : '本次启动的输出和错误会显示在这里。'}</p> :
        rows.map(({ at, source, text }, index) =>
        <div key={index} data-stream={diagnostic(source) ? 'stderr' : source}>
          <time dateTime={at}>{Number.isFinite(Date.parse(at)) ? logTime.format(Date.parse(at)) : '—'}</time>
          <span>{source}</span><bdi>{text}</bdi>
        </div>)}
    </div>
  </section>;
}

const toolLabels = { node: 'Node.js', npm: 'npm', python: 'Python', static: '静态网页' };
const toolStates = { ready: '可用', missing: '未找到', incompatible: '不兼容' };
const platformLabels: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };

function RuntimeStages({ plan, url, blocked, starting }: {
  plan: AppRuntime; url?: string; blocked: boolean; starting: boolean;
}) {
  const runtimeState = starting ? '正在启动' : ({
    idle: '等待确认', failed: '启动失败', running: '服务正在运行',
    stopped: '会话已停止', stopping: '正在停止', starting: '正在启动',
  })[plan.state];
  const environmentState = blocked ? '需要处理' :
    plan.environment?.tools.length ? '本机探测通过' : '未提供探测结果';
  return <ol className="app-runtime-stages" aria-label="运行检查阶段">
    <li data-stage={blocked ? 'warn' : plan.environment?.tools.length ? 'ready' : 'waiting'}>
      <Cable aria-hidden="true" /><div><strong>运行环境</strong><span>{environmentState}</span></div>
    </li>
    <li data-stage={starting ? 'working' : plan.state === 'running' ? 'ready' : plan.state === 'failed' ? 'warn' : 'waiting'}>
      <Terminal aria-hidden="true" /><div><strong>后台终端</strong><span>{runtimeState}</span></div>
    </li>
    <li data-stage={url ? 'ready' : 'waiting'}>
      <AppWindow aria-hidden="true" /><div><strong>应用预览</strong><span>{url ? '本机地址已通过核验' : '等待可用地址'}</span></div>
    </li>
  </ol>;
}

function Environment({ plan }: { plan: AppRuntime }) {
  const environment = plan.environment;
  if (!environment?.tools.length) return <p className="app-runtime-note">此记录未提供本机工具探测结果。下面仅列出项目要求和启动计划。</p>;
  return <section className="app-detected" aria-label="本机环境探测">
    <header><Box aria-hidden="true" />本机探测
      <Badge tone="neutral">{Object.hasOwn(platformLabels, environment.platform) ? platformLabels[environment.platform] : environment.platform}</Badge>
    </header>
    <ul>{environment.tools.map(tool => <li key={tool.id} data-tool={tool.id} data-tool-state={tool.status}>
      <div><strong>{toolLabels[tool.id]}</strong>{tool.version && <code>{tool.version}</code>}</div>
      <Badge tone={tool.status === 'ready' ? 'green' : 'amber'}>{toolStates[tool.status]}</Badge>
      <p>{tool.detail}</p>
    </li>)}</ul>
    <p className="app-runtime-note">只检查已安装工具和版本，不会自动安装系统环境。依赖安装与项目运行需要确认。</p>
  </section>;
}

function Steps({ plan }: { plan: AppRuntime }) {
  return <ol className="app-steps">{plan.commands.map((command, index) =>
    <li key={index}><code>{command}</code></li>)}</ol>;
}

function Approval({ plan, title, restart, cancel, approve }: {
  plan: AppRuntime; title: string; restart: boolean; cancel: () => void; approve: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  return <dialog ref={dialog} aria-labelledby="app-confirm-title" className="studio-dialog app-approval"
    onCancel={event => { event.preventDefault(); cancel(); }}>
    <h2 id="app-confirm-title">{restart ? '重启' : '启动'}这个应用？</h2>
    <p><bdi>{title}</bdi> · <code>{plan.commit.slice(0, 12)}</code></p>
    <Steps plan={plan} />
    <p>仅在信任该版本的源码和依赖时继续。{plan.kind === 'static'
      ? '网页脚本将在浏览器中运行。'
      : plan.preparedFingerprint ? '使用已核验的本机运行包与本机已有依赖，不联网安装；若有匹配的运行进程则接入，否则使用独立试运行数据。临时目录不是系统沙箱，代码可能访问你的文件和网络。'
      : '工作台会联网安装依赖并在本机执行项目代码。临时目录不是系统沙箱，代码可能访问你的文件和网络。'}
      {restart && (plan.preparedFingerprint ? '重启会刷新工作台会话，不会关闭已接入的外部服务。' : '重启会停止当前会话并重建临时环境。')}</p>
    <div className="studio-actions justify-end">
      <Button variant="secondary" autoFocus onClick={cancel}>取消</Button>
      <Button name="confirm-preview" onClick={approve}>{restart ? '信任并重启' : '信任并启动'}</Button>
    </div>
  </dialog>;
}

function LiveFrame({ plan, url }: { plan: AppRuntime; url: string }) {
  const [refresh, setRefresh] = useState(0);
  const [openError, setOpenError] = useState(false);
  const desktop = typeof window !== 'undefined' && window.orchestratorDesktop;
  const openText = <><ExternalLink className="size-3.5" aria-hidden="true" />浏览器打开</>;
  return <section className="app-live" aria-label="应用窗口" data-managed-runtime-live="">
    <header>
      <strong>实时预览</strong>
      <code>{url}</code>
      <Button variant="ghost" size="icon" aria-label="重新加载页面" onClick={() => setRefresh(n => n + 1)}>
        <RefreshCw aria-hidden="true" className="size-3.5" />
      </Button>
      {desktop ? <Button variant="secondary" size="sm" data-preview-action="open" onClick={async () => {
        try { setOpenError(!await desktop.openAppPreview?.(plan.runId, plan.sessionId!)); }
        catch { setOpenError(true); }
      }}>{openText}</Button> : <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
        data-preview-action="open" className={buttonStyles({ size: 'sm', variant: 'secondary' })}>{openText}</a>}
    </header>
    {openError && <Notice tone="warning">无法在浏览器打开，请核对应用会话是否仍在运行。</Notice>}
    <iframe key={refresh} data-live-preview="" title="集成应用实时预览" src={url}
      referrerPolicy="no-referrer" sandbox="allow-scripts allow-forms allow-same-origin"
      allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'" />
  </section>;
}

function RepairDialog({ draft, plan, cancel }: { draft: RepairDraft; plan: AppRuntime; cancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const navigate = useNavigate();
  const [goal, setGoal] = useState(draft.goal);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  async function submit() {
    if (!goal.trim() || pending.current) return;
    setBusy(true);
    setError('');
    pending.current = true;
    try {
      // Recheck the failed session before creating a new iteration.
      const latest = await repairDraft(plan);
      if (latest.goal !== draft.goal || !dialog.current?.open) throw new Error('失败记录已变化，请重新生成草稿。');
      const next = await startRunIteration(draft.runId, goal.trim(), draft.commit);
      if (!next.id) throw new Error('没有收到新运行编号，请先核对运行记录。');
      if (dialog.current?.open) navigate('/runs/' + encodeURIComponent(next.id));
    } catch (e) {
      setError(e instanceof Error && e.name === 'Error' ? e.message : '创建结果未确认，请先检查运行记录，避免重复提交。');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return <dialog ref={dialog} data-repair-dialog="" className="studio-dialog app-approval" aria-labelledby="repair-title"
    onCancel={event => { event.preventDefault(); if (!busy) cancel(); }}>
    <h2 id="repair-title">核对 Agent 修复任务</h2>
    <p>以 <code>{draft.commit.slice(0, 12)}</code> 创建独立迭代。提交后由 PM 开始规划，确认方案后再执行。不会改写原交付。</p>
    <textarea className="block min-h-60 w-full rounded-lg border border-line bg-subtle p-3 text-sm leading-6"
      aria-label="修复需求" maxLength={8000} value={goal} disabled={busy} onChange={event => setGoal(event.currentTarget.value)} />
    <p>草稿不含原始日志。补充信息时请勿粘贴密钥。</p>
    {error && <Notice tone="error">{error}</Notice>}
    <div className="studio-actions justify-end">
      <Button variant="secondary" autoFocus disabled={busy} onClick={cancel}>取消</Button>
      <Button name="confirm-repair" disabled={busy || !goal.trim()} onClick={submit}>
        {busy ? '正在创建…' : '创建修复迭代'}
      </Button>
    </div>
  </dialog>;
}

function planKey(plan: AppRuntime) {
  return JSON.stringify([plan.runId, plan.revision, plan.commit, plan.sessionId, plan.state, plan.kind,
    plan.commands, plan.requirements, plan.blockers, plan.environment, plan.preparedFingerprint]);
}

export function RuntimePanel({ runId, title, canRepair, generation }: { runId: string; title: string; canRepair: boolean; generation?: number }) {
  const [draft, setDraft] = useState<RepairDraft>();
  const { data, loading, connected, stale, lastSuccessAt, reload, refresh } =
    useLiveSnapshot(() => readRuntime(runId, generation), { retainOnError: true });
  const [approval, setApproval] = useState<string>();
  const [busy, setBusy] = useState<RuntimeAction | 'repair'>();
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const snapshot = data && 'data' in data ? data.data : undefined;
  // Historical logs are safe to inspect; never route actions or an iframe to a stale session.
  const plan = stale ? undefined : snapshot;
  const active = plan && ['starting', 'running', 'stopping'].includes(plan.state);
  const key = plan && planKey(plan);
  useEffect(() => { setApproval(undefined); setDraft(undefined); }, [key]);
  useLiveRefresh(connected && !active && !busy, refresh, { runId, refreshIntervalMs: 1500 });
  useEffect(() => {
    if (!active || busy) return;
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 1000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [active, busy, refresh]);

  async function act(snapshot: AppRuntime, action: RuntimeAction | 'repair') {
    if (pending.current) return;
    pending.current = true;
    setApproval(undefined);
    setBusy(action);
    setError('');
    try {
      if (action === 'repair') {
        const draft = await repairDraft(snapshot);
        if (mounted.current) setDraft(draft);
      } else {
        await controlRuntime(snapshot, action);
      }
    } catch (e) {
      if (mounted.current) setError(e instanceof Error && e.name === 'Error' ? e.message :
        '未收到完整回执，请刷新状态确认结果。不会自动重复操作。');
    } finally {
      if (mounted.current) await reload();
      pending.current = false;
      if (mounted.current) setBusy(undefined);
    }
  }

  if (loading) return <Notice tone="loading">正在核对集成版本和本机环境…</Notice>;
  if (!plan) return <section className="app-runtime" aria-label="应用运行环境">
    {!stale && <DeliveryActionsCard runId={runId} generation={generation} />}
    <Notice tone="warning">
      {generation && generation > 1 && !stale && <strong className="block">V{generation} 仅显示本版交付与预览；上一版保留在原运行记录。</strong>}
      {!stale && data && 'message' in data ? data.message : '暂时无法核对本机状态。已启动的应用可能仍在后台。'}
      {stale && snapshot && <> 操作已暂停，仅显示{lastSuccessAt ? logTime.format(lastSuccessAt) : '上次'}核对的日志。</>}
      <Button size="sm" variant="ghost" onClick={reload}>重新检查</Button>
    </Notice>
    {stale && snapshot && <Console key={snapshot.sessionId} logs={snapshot.logs} />}
  </section>;

  const url = previewUrl(plan, typeof window === 'undefined' ? '' : window.location.port);
  const running = plan.state === 'running';
  const blocked = plan.blockers.length > 0 || plan.kind === 'unsupported' ||
    Boolean(plan.environment?.tools.some(tool => tool.status !== 'ready'));
  const starting = plan.state === 'starting' || busy === 'start' || busy === 'restart';
  const [status, tone] = phases[plan.state];
  return <section className="app-runtime" aria-label="应用运行环境" data-app-state={plan.state}>
    <DeliveryActionsCard runId={runId} generation={generation} runtimePlan={plan} runtimeBusy={!!busy}
      onManagedPreview={() => {
        if (!key || busy) return;
        if (!active && mayLaunch(plan)) setApproval(key);
        else document.querySelector(url ? '[data-managed-runtime-live]' : '[data-managed-runtime-card]')?.scrollIntoView({block:'start'});
      }} />
    <Card className="app-runtime-card" data-managed-runtime-card="">
      <header className="app-runtime-head">
        <div>
          <RunVersionBadge run={plan} />
          <h2>{runtimeKinds[plan.kind]}</h2>
          <Badge tone={blocked && !active ? 'amber' : tone} dot>
            {blocked && !active ? '环境未就绪' : status}
          </Badge>
          <code title={plan.commit}>#{plan.commit.slice(0, 8)}</code>
        </div>
        <div className="studio-actions">
          <Button variant="ghost" size="icon" aria-label="重新检查运行环境" disabled={!!busy}
            onClick={() => { setError(''); void reload(); }}><RefreshCw className="size-4" aria-hidden="true" /></Button>
          {mayLaunch(plan) && <Button size="sm" variant={running ? 'secondary' : 'primary'} disabled={!!busy}
            data-preview-action={running ? 'restart' : 'start'} onClick={() => setApproval(key)}>
            {running ? <RotateCcw className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
            {running ? '重启' : plan.state === 'failed' ? '重新启动' : '启动应用'}
          </Button>}
          {(running || plan.state === 'starting') && <Button size="sm" variant="secondary" disabled={!!busy}
            data-preview-action="stop" onClick={() => act(plan, 'stop')}>
            <Square className="size-3.5" aria-hidden="true" />{busy === 'stop' ? '停止中…' : '停止'}
          </Button>}
        </div>
      </header>
      <RuntimeStages plan={plan} url={url} blocked={blocked} starting={starting} />
      <div className="app-runtime-feedback" role="status">
        {starting && <p>工作台在后台终端执行启动步骤。请在控制台查看实际输出，服务可用后会自动打开预览。</p>}
      </div>
      {plan.blockers.map((text, i) => <Notice key={i} tone="warning">{text}</Notice>)}
      {error && <Notice tone="error">{error}</Notice>}
      {plan.error && <Notice tone="error">{plan.error}</Notice>}
      {plan.state === 'failed' && plan.sessionId && <div className="app-draft">
        <Button size="sm" variant="secondary" disabled={!!busy || !canRepair} data-preview-action="repair" onClick={() => act(plan, 'repair')}>
          <Sparkles className="size-4" aria-hidden="true" />{busy === 'repair' ? '正在生成…' : '生成 Agent 修复草稿'}
        </Button>
        <span>{canRepair ? '仅带入失败阶段与版本等摘要，不发送原始日志。核对后可创建独立迭代。' : '原运行还未完成，暂不能创建修复迭代。'}</span>
      </div>}
      <Environment plan={plan} />
      <details className="app-environment" open={!active}>
        <summary><ShieldCheck className="size-4" aria-hidden="true" />运行环境与启动步骤</summary>
        {plan.requirements.map((text, i) => <p key={i}>{text}</p>)}
        {plan.commands.length > 0 && <Steps plan={plan} />}
      </details>
      {url ? <LiveFrame key={plan.sessionId} plan={plan} url={url} /> :
        running ? <Notice tone="warning">地址未通过本机校验，已阻止嵌入和外部打开。可以停止应用后重新检查。</Notice> :
        <div className="app-live-placeholder">
          <AppWindow aria-hidden="true" /><div><strong>{starting ? '正在等待本机服务' : '这里将显示实际运行的应用'}</strong>
            <p>{starting ? '服务返回有效地址后，预览会自动出现。' : '查看源码不会启动项目。只有通过启动检查的服务才可嵌入。'}</p></div>
        </div>}
      <p className="app-runtime-note">{running
        ? plan.preparedFingerprint ? '仅确认服务已启动，不代表功能验收通过。停止预览仅结束工作台拥有的会话或断开已接入的本机进程。' : '仅确认服务已启动，不代表功能验收通过。切换页面不会停止应用，请在演示后点击停止。'
        : active ? '请留意控制台。离开页面不会中断当前操作。'
        : '有集成版本不代表应用可以正常运行。请先检查启动步骤，只运行可信项目。'}</p>
    </Card>
    <Console key={plan.sessionId} logs={plan.logs} />
    {canRepair && draft && draft.sessionId === plan.sessionId && draft.commit === plan.commit && plan.state === 'failed' &&
      <RepairDialog draft={draft} plan={plan} cancel={() => setDraft(undefined)} />}
    {approval && approval === key && <Approval plan={plan} title={title} restart={running}
      cancel={() => setApproval(undefined)} approve={() => act(plan, running ? 'restart' : 'start')} />}
  </section>;
}
