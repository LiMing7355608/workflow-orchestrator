import { shortcutModifier } from '../../lib/platform';
import { LopPet, type LopRunContext } from './LopPet';
import { createContext, useEffect, useLayoutEffect, useContext, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight, CornerDownRight, Cable, Terminal, Workflow, MessagesSquare, FileCheck2, MonitorPlay, X } from 'lucide-react';
import { hasActiveModal, restorePanelFocus } from '../../lib/focus-trap';
import { RunListContext } from '../../lib/run-list-source';
import { AgentMood } from '../agents/AgentMood';
import { InboxContext } from '../home/WorkbenchInbox';
import './workspace-companion.css';

const moods = {
  running: 'running', completed: 'completed', failed: 'failed',
  waiting_for_boss: 'waiting', draft: 'pending', paused: 'interrupted',
} as const;

const guides = [
  { id: 'api', icon: Cable, label: '网页 API', title: '配置网页 API', destination: '网页 API', path: '/settings', steps: [
    ['选择服务商', '点「添加接口」，选择服务商预设。没有预设就选「手动配置」。'],
    ['填写连接信息', '按服务商文档选择协议，粘贴服务地址（Base URL），不要填聊天网页的网址。密钥只填在「API 密钥」栏。'],
    ['指定默认模型', '点「读取模型」选择模型。没有目录时，手动输入模型 ID。'],
    ['验证并保存', '「测试连接」可能计费。收到回复后点「保存接口」，确认已启用。'],
  ], note: '仅保存不代表已连通。更换地址或协议后，需要重新填写密钥。' },
  { id: 'cli', icon: Terminal, label: '本机 CLI', title: '接入本机 CLI', destination: '客户端列表', path: '/agents', steps: [
    ['准备客户端', '在电脑上安装客户端，在终端按服务商的说明登录，确认命令可以运行。'],
    ['核对执行权限', '在「客户端」找到它，展开「命令、能力与权限」核对配置。'],
    ['确认能收到回复', '核对账号和模型后点「测试调用」，这可能计费。通过后打开开关，允许工作流调度。'],
  ], note: '如果手里的是服务地址和 API 密钥，请改用「网页 API」。' },
  { id: 'new', icon: Workflow, label: '新建运行', title: '从目标开始一次运行', destination: '新建运行', path: '/new', steps: [
    ['说明交付目标', '写清要做什么、产出哪些文件，以及怎样才算完成。'],
    ['确认工作范围', '核对工作目录和各角色使用的模型，再生成任务草案。'],
    ['检查分工与依赖', '在「任务拆解」核对分工，在「编排图」看哪些任务能并行、哪些需要等待，确认后再派发。'],
    ['回到某项任务', '打开节点，点「复制定位码」。下次按 ' + shortcutModifier + '+K，粘贴并回车，直达本机的任务概览或当前交付证据。'],
  ], note: '例如：生成一份销售月报，交付 PDF 和明细表，表中合计必须与原始数据一致。' },
  { id: 'meeting', icon: MessagesSquare, label: '会议与分工', title: '把会议决定交给 PM', destination: '会议协作', path: '/meetings', steps: [
    ['分配角色，先对齐验收', '在「会议讨论」说清不同意见；有分歧就到「复核与裁决」查看依据，写下可复验的结果。'],
    ['把方案交给编排器', '到「项目文档」打开本场计划书。已收敛时点「用此规格运行」；有待确认条件时点「用此规格试运行」，并注明要验证的范围。'],
    ['核对职责和模型，再派发', 'PM 根据本轮会议职责拆解任务，并从你授权的 CLI、模型和挡位里挑选。确认草案后才开工。'],
    ['到监控看执行，向 PM 提问', '在「Agent 监控」看每个角色当前任务、排队和记录；问题发给编排器。点「向编排器汇报想法」只带上下文，不会自动发送。'],
  ], note: '试运行是把会议假设落到任务上，不等于模拟回放；连接真实模型时仍可能计费。' },
  { id: 'preview', icon: MonitorPlay, label: '运行与预览', title: '从运行记录打开成品', destination: '运行与预览', path: '/preview', steps: [
    ['找到对应的一次运行', '选择要检查的记录，核对集成版本。只看任务代码时，选「查看源码」，不用启动应用。'],
    ['先读计划，再在本机启动', '应用入口已集成时，核对启动计划、所需环境和依赖，确认后再启动。页面打不开时，先看启动日志。'],
    ['在成品里复验会议约定', '用会议里的操作步骤复测，再记下实际结果。记录里显示「交付记录符合」不代表交互已经实测。'],
  ], note: '带「示例回放」标记的页面不读取、不启动本机应用。已发布源码的静态预览也不会执行脚本和后端。' },
  { id: 'verify', icon: FileCheck2, label: '中断核验', title: '中断后，先核对产物', destination: '运行记录', path: '/runs', steps: [
    ['定位中断', '打开对应运行，在「事件流」找到中断时间，再到「Agent 监控」核对这次调用。'],
    ['查看本轮变更', '已失败的任务可点「核对失败节点」，选中对应任务后点「预览重跑」。如果有产物核验结果，先与本轮文件对照。'],
    ['决定是否重跑', '逐项检查交付内容和验收结果。确认没有任务仍在写入，再决定是否重新执行。'],
  ], note: '缺少回执不代表没有写文件。发现文件变化，也不代表验收通过。' },
] as const;

type Current = LopRunContext;

function onGuidePage(pathname: string, path: string) {
  return pathname === path || pathname === path + '/' || (path === '/meetings' && pathname.startsWith('/meetings/'));
}

function contextualTopic(pathname: string, run?: Current['run']) {
  if (run?.recoveryIssue || run?.status === 'failed') return 'verify';
  if (run?.status === 'draft') return 'new';
  return guides.find(({ path }) => path !== '/runs' &&
    onGuidePage(pathname, path))?.id;
}

function focusTopic(panel: HTMLDialogElement) {
  const tab = panel.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  (tab?.offsetWidth ? tab : panel.querySelector('select'))?.focus({ preventScroll: true });
}

const CurrentRun = createContext<Current | undefined>(undefined);
const RegisterRun = createContext<((context?: Current) => void) | null>(null);

// Keep the reminder reader mounted across route changes. Only the detail page knows
// how to navigate its planning/monitor tabs without losing the current draft.
export function CompanionHost({ children }: { children: React.ReactNode }) {
  const [current, register] = useState<Current>();
  return <RegisterRun.Provider value={register}>
    <CurrentRun.Provider value={current}>{children}</CurrentRun.Provider>
  </RegisterRun.Provider>;
}

export function RunCompanion({ run, monitor, onOpen }: Current) {
  const register = useContext(RegisterRun);
  const latest = useRef(onOpen);
  useLayoutEffect(() => { latest.current = onOpen; });
  useLayoutEffect(() => {
    register?.({ run, monitor, onOpen: () => latest.current() });
    return () => register?.();
  }, [run, monitor, register]);
  return null;
}

export function WorkspaceCompanion({ current: override }: { current?: Current }) {
  const registered = useContext(CurrentRun);
  const current = override ?? registered;
  const list = useContext(RunListContext);
  const inbox = useContext(InboxContext);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { pathname, search } = useLocation();
  const inCatalogue = new URLSearchParams(search).get('view') === 'clients';
  const recommended = contextualTopic(pathname, current?.run);
  // Freeze the article for this reading session, even if a live run fails while reading.
  const [choice, setChoice] = useState<number>();
  const selected = choice ?? Math.max(0, guides.findIndex(topic => topic.id === recommended));
  const setSelected = (index: number) => {
    setChoice(index);
    const page = dialog.current?.querySelectorAll<HTMLElement>('[role="tabpanel"]')[index];
    if (page) page.scrollTop = 0;
  };
  useEffect(() => {
    const compact = window.matchMedia('(max-width:43rem)');
    const resize = () => {
      const panel = dialog.current;
      if (!panel?.open) return;
      const focused = document.activeElement;
      if (focused === document.body || focused === panel || focused?.closest('.lop-index')) focusTopic(panel);
    };
    compact.addEventListener('change', resize);
    return () => compact.removeEventListener('change', resize);
  }, []);
  function navigate(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? guides.length - 1
      : event.key === 'ArrowDown' ? (index + 1) % guides.length
      : event.key === 'ArrowUp' ? (index + guides.length - 1) % guides.length : null;
    if (next === null) return;
    event.preventDefault();
    setSelected(next);
    dialog.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }
  const [checking, setChecking] = useState(false);
  const [rechecked, setRechecked] = useState(false);
  useEffect(() => { if (list?.source === 'live') setRechecked(false); }, [list?.source]);
  const live = list?.source === 'live';
  const offline = list?.source === 'offline';
  const active = live && list ? list.runs.filter(run => run.status === 'running' && !run.recoveryIssue) : [];
  const pending = live && inbox?.data.ready ? inbox.data.entries.length : 0;
  const connecting = list?.source === 'checking' || (offline && checking);
  const mood = connecting ? 'checking' : offline ? 'offline'
    : list?.source === 'demo' ? 'idle'
    : current ? current.run.recoveryIssue ? 'checking' : moods[current.run.status]
    : active.length > 1 ? 'parallel' : active.length ? 'running' : pending ? 'waiting' : 'idle';
  const status = connecting ? '正在检测本地服务…' : offline ? '服务离线'
    : current ? '' : active.length ? active.length + ' 运行中' : pending ? pending + ' 待处理' : '';
  const close = () => dialog.current?.close();
  async function recheck() {
    if (checking || !list) return;
    setChecking(true);
    setRechecked(false);
    // reload resolves even on a failed read. Only show the result if still offline.
    try { await list.reload(); } catch { /* The connection state is authoritative. */ }
    finally { setRechecked(true); setChecking(false); }
  }
  function open() {
    const panel = dialog.current;
    if (!panel || hasActiveModal()) return;
    setRechecked(false);
    setSelected(selected);
    panel.showModal();
    panel.scrollTop = 0;
    focusTopic(panel);
  }
  return <>
    <LopPet trigger={trigger} guideId={id} onGuide={open} mood={mood} status={status} current={current} active={active} />
    <dialog id={id} ref={dialog} className="dot-guide" data-dot-guide="" aria-labelledby={id + '-title'}
      onClose={() => { if (!dialog.current?.open) { setChoice(undefined); restorePanelFocus(trigger.current, dialog.current); } }}>
      <div className="dot-guide-head">
        <div className="lop-guide-heading">
          <AgentMood state="idle" companion />
          <div><h2 id={id + '-title'}>Lop 操作手册</h2>
            <p>找入口、看证据、复验成品。</p></div>
        </div>
        <button type="button" aria-label="关闭操作手册" onClick={close}><X size={18} /></button>
      </div>
      <div className="lop-reader">
        <div className="lop-index">
          <p className="lop-index-heading" aria-hidden="true">按操作选主题</p>
          <div role="tablist" aria-label="操作主题" aria-orientation="vertical">
            {guides.map(({ id: topic, icon: Icon, label: name }, i) =>
              <button key={topic} type="button" role="tab" data-guide-topic={topic} data-contextual={topic === recommended || undefined}
                id={id + '-tab-' + topic} aria-controls={id + '-page-' + topic}
                aria-selected={selected === i} tabIndex={selected === i ? 0 : -1}
                onClick={() => setSelected(i)} onKeyDown={event => navigate(event, i)}>
                <Icon size={17} aria-hidden="true" />{name}{topic === recommended && <small>当前相关</small>}
              </button>)}
          </div>
          <select data-guide-select="" aria-label="操作主题" value={selected} onChange={event => setSelected(Number(event.target.value))}>
            {guides.map(({ id: topic, label: name }, i) => <option key={topic} value={i}>{name}{topic === recommended ? ' · 当前相关' : ''}</option>)}
          </select>
        </div>
        {guides.map(({ id: topic, title, path, destination, steps, note }, i) =>
          <section key={topic} role="tabpanel" id={id + '-page-' + topic} aria-labelledby={id + '-tab-' + topic}
            hidden={selected !== i} tabIndex={0} className="lop-page">
            <div className="lop-page-title">
              <div><p className="lop-article-label">{topic === 'api' || topic === 'cli' ? '环境准备' : '工作台实操'}</p><h3>{title}</h3></div>
              {onGuidePage(pathname, path) && (topic !== 'cli' || inCatalogue) ?
                <button type="button" data-guide-return={topic} onClick={close}>返回当前页<ArrowRight size={15} aria-hidden="true" /></button> :
                <Link data-guide-jump={topic} to={list?.path(topic === 'cli' ? '/agents?view=clients' : path) ?? (topic === 'cli' ? '/agents?view=clients' : path)} onClick={close}>
                  前往{destination}<ArrowRight size={15} aria-hidden="true" />
                </Link>}
            </div>
            {topic === 'cli' && <details data-guide-google-cli="" className="lop-cli-choice">
              <summary>Gemini CLI 与 Antigravity CLI 怎么选？</summary>
              <dl>
                <dt><code>agy</code></dt>
                <dd><strong>Antigravity CLI</strong> · 个人免费版、Google AI Pro 或 Ultra 用户请选这项。先在终端运行 agy 登录，再在工作台启用。</dd>
                <dt><code>gemini</code></dt>
                <dd><strong>Gemini CLI</strong> · 使用 Gemini Code Assist Standard、Enterprise 或受支持的付费 API 密钥时，仍可沿用。</dd>
              </dl>
              <p>检测到命令不代表已登录。工作台不会自动迁移配置。{' '}
                <a href="https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/"
                  target="_blank" rel="noopener noreferrer">Google 迁移说明（英文，另开窗口）</a>
              </p>
            </details>}
            <ol>{steps.map(([heading, detail]) => <li key={heading}><strong>{heading}</strong><p>{detail}</p></li>)}</ol>
            <p className="lop-note"><CornerDownRight size={16} aria-hidden="true" />{note}</p>
          </section>)}
      </div>
      <nav aria-label="快捷跳转">
        <span>快捷入口</span>
        {offline && <button type="button" data-guide-jump="recheck" disabled={checking} aria-busy={checking}
          onClick={() => void recheck()}>{checking ? '正在检测本地服务' : '本地服务未连接，点击重新检测'}</button>}
        {current && <button type="button" data-guide-jump={current.monitor ? 'events' : 'monitor'}
          onClick={() => { close(); current.onOpen(); }}>{current.monitor ? '打开本次事件流' : '打开本次 Agent 监控'}</button>}
        {!current && active.length > 0 && <Link data-guide-jump="active" onClick={close}
          to={active.length === 1 ? '/runs/' + encodeURIComponent(active[0]!.id) + '?view=monitor' : '/runs?status=running'}>
          {active.length === 1 ? '查看 Agent 监控：' + active[0]!.title : '查看 ' + active.length + ' 个正在运行的工作流'}</Link>}
        {live && inbox && <button type="button" data-guide-jump="inbox" onClick={() => { close(); inbox.open(); }}>
          全局待处理{pending ? ' · ' + pending : ''}</button>}
        <Link data-guide-jump="runs" to={list?.path('/runs') ?? '/runs'} onClick={close}>运行记录</Link>
      </nav>
      {offline && rechecked && <p role="status">未能连接，请检查本地服务后重试。</p>}
    </dialog>
  </>;
}
