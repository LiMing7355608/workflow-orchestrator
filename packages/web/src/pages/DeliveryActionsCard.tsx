import {
  AppWindow,
  ExternalLink,
  FolderOpen,
  Monitor,
  Package,
  Play,
  RefreshCw,
  Rocket,
  Square,
  Terminal,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RunVersionBadge } from '../components/run/RunVersionBadge';
import { Badge, type BadgeTone } from '../components/ui/Badge';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Notice } from '../components/ui/Workspace';
import { mayLaunch,previewUrl,type AppRuntime } from '../lib/app-runtime';
import {
  launchPackagedApp,
  launcherModeLabels,
  openDeliveryFolder,
  readDeliveryActions,
  startDesktopPackage,
  startTerminalPreview,
  stopTerminalPreview,
  terminalPreviewUrl,
  type DeliveryActionsSnapshot,
  type DeliveryLogLine,
} from '../lib/delivery-actions';

const logTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false });

function terminalBadge(state: DeliveryActionsSnapshot['terminal']['state']): [string, BadgeTone] {
  switch (state) {
    case 'starting':
      return ['终端启动中', 'blue'];
    case 'running':
      return ['终端预览中', 'green'];
    case 'failed':
      return ['启动失败', 'red'];
    case 'stopped':
      return ['已停止', 'neutral'];
    default:
      return ['就绪', 'neutral'];
  }
}

function packagerBadge(state: DeliveryActionsSnapshot['packager']['state']): [string, BadgeTone] {
  switch (state) {
    case 'packaging':
      return ['npm 打包中', 'blue'];
    case 'completed':
      return ['桌面端已打包', 'green'];
    case 'failed':
      return ['打包失败', 'red'];
    default:
      return ['未打包', 'neutral'];
  }
}

function MiniLogView({ title, logs }: { title: string; logs: DeliveryLogLine[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  if (!logs.length) return null;
  return (
    <section className="app-console delivery-mini-console" aria-label={title}>
      <header>
        <h3>
          <Terminal className="size-3.5" aria-hidden="true" />
          {title}
        </h3>
        <span className="text-xs text-[#9bb3d6]">{logs.length} 条记录</span>
      </header>
      <div className="app-console-log" ref={box} tabIndex={0} role="log">
        {logs.map((line, index) => (
          <div key={index} data-stream={line.source.includes('stderr') ? 'stderr' : 'stdout'}>
            <time dateTime={line.at}>{Number.isFinite(Date.parse(line.at)) ? logTime.format(Date.parse(line.at)) : '—'}</time>
            <span>{line.source}</span>
            <bdi>{line.text}</bdi>
          </div>
        ))}
      </div>
    </section>
  );
}

export function DeliveryActionsCard({
  runId,
  initialSnapshot,
  generation,
  runtimePlan,
  runtimeBusy,
  onManagedPreview,
}: {
  runId: string;
  initialSnapshot?: DeliveryActionsSnapshot;
  generation?: number;
  runtimePlan?: AppRuntime;
  runtimeBusy?: boolean;
  onManagedPreview?: () => void;
}) {
  const [snapshot, setSnapshot] = useState<DeliveryActionsSnapshot | null>(initialSnapshot ?? null);
  const [busy, setBusy] = useState<'terminal' | 'package' | 'folder' | 'launch' | 'refresh' | null>(null);
  const [error, setError] = useState('');
  const [frameKey, setFrameKey] = useState(0);
  const [openErr, setOpenErr] = useState(false);
  const mounted = useRef(true);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setBusy('refresh');
      try {
        const next = await readDeliveryActions(runId, undefined, generation);
        if (mounted.current) {
          setSnapshot(next);
          if (!silent) setError('');
        }
      } catch (e) {
        if (mounted.current && !silent) {
          setError(e instanceof Error ? e.message : '读取交付启动脚本状态失败。');
        }
      } finally {
        if (mounted.current && !silent) setBusy(null);
      }
    },
    [runId, generation],
  );

  useEffect(() => {
    mounted.current = true;
    if (!initialSnapshot) {
      void load(true);
    }
    return () => {
      mounted.current = false;
    };
  }, [initialSnapshot, load]);

  const activePolling =
    snapshot?.terminal.state === 'starting' ||
    snapshot?.terminal.state === 'running' ||
    snapshot?.packager.state === 'packaging';

  useEffect(() => {
    if (!activePolling) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true);
    }, 1000);
    return () => clearInterval(timer);
  }, [activePolling, load]);

  if (!snapshot) return null;
  // Delivery actions and runtime can never refer to two different editions.
  if (snapshot.runId !== runId || (generation !== undefined && snapshot.generation !== generation) ||
      (generation !== undefined && runtimePlan && (runtimePlan.runId !== runId || runtimePlan.revision !== snapshot.revision || runtimePlan.commit !== snapshot.commit))) {
    return <div data-delivery-scope-mismatch=""><Notice tone="warning">交付版本与当前运行记录不一致，已暂停交付操作。</Notice></div>;
  }

  const { scripts, terminal, packager } = snapshot;
  const termActive = terminal.state === 'starting' || terminal.state === 'running';
  const packing = packager.state === 'packaging';
  // The legacy terminal scan describes the immutable source directory, not
  // a manifest-bound native runtime. Reuse the authoritative fresh runtime
  // snapshot, only for exactly this delivery and never expose a second iframe.
  const native = !termActive && !scripts.canPreview && runtimePlan?.runId === runId &&
    snapshot.runId === runId && runtimePlan.revision === snapshot.revision && runtimePlan.commit === snapshot.commit &&
    runtimePlan.kind === 'fullstack' && /^[a-f0-9]{64}$/.test(runtimePlan.preparedFingerprint ?? '') ? runtimePlan : undefined;
  const nativeUrl = native && previewUrl(native,typeof window === 'undefined' ? '' : window.location.port);
  const nativeState: Record<AppRuntime['state'], [string,BadgeTone]> = {
    idle: native && !mayLaunch(native) ? ['环境未就绪','amber'] : ['本机预览待启动','neutral'], starting: ['启动中','blue'], running: nativeUrl ? ['运行中','green'] : ['地址待核对','amber'],
    failed: ['启动异常','red'], stopping: ['停止中','amber'], stopped: native && !mayLaunch(native) ? ['环境未就绪','amber'] : ['预览已停止','neutral'],
  };
  const [termLabel,termTone] = native ? nativeState[native.state] : terminalBadge(terminal.state);
  const nativeAction = native && (native.state === 'running' || native.state === 'starting' || native.state === 'stopping' ||
    !mayLaunch(native) ? '查看运行状态' : '运行预览');
  const [packLabel, packTone] = packagerBadge(packager.state);
  const liveUrl = terminalPreviewUrl(terminal, typeof window === 'undefined' ? '' : window.location.port);
  const desktop = typeof window !== 'undefined' ? window.orchestratorDesktop : undefined;
  const isMacHost = scripts.currentPlatform === 'darwin';
  const isWinHost = scripts.currentPlatform === 'win32';

  async function handleStartTerminal() {
    if (!snapshot || busy) return;
    setBusy('terminal');
    setError('');
    setOpenErr(false);
    try {
      const next = await startTerminalPreview(snapshot.runId, snapshot.revision);
      if (mounted.current) setSnapshot(next);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : '无法启动终端运行脚本。');
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  async function handleStopTerminal() {
    if (!snapshot || !terminal.sessionId || busy) return;
    setBusy('terminal');
    setError('');
    try {
      const next = await stopTerminalPreview(snapshot.runId, terminal.sessionId);
      if (mounted.current) setSnapshot(next);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : '停止终端预览失败。');
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  async function handlePackage() {
    if (!snapshot || busy) return;
    setBusy('package');
    setError('');
    try {
      const next = await startDesktopPackage(snapshot.runId, snapshot.revision, snapshot.packager.packageFingerprint);
      if (mounted.current) setSnapshot(next);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : '启动 npm 桌面端打包失败。');
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  async function handleOpenFolder(target: 'delivery' | 'package') {
    if (!snapshot || busy) return;
    setBusy('folder');
    setError('');
    try {
      await openDeliveryFolder(snapshot.runId, snapshot.revision, target);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : '无法打开本地目录。');
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  async function handleLaunchPackaged() {
    if (!snapshot || !packager.jobId || busy) return;
    setBusy('launch');
    setError('');
    try {
      await launchPackagedApp(snapshot.runId, snapshot.revision, packager.jobId);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : '无法启动已打包桌面程序。');
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  return (
    <Card className="app-runtime-card delivery-actions-card" data-delivery-actions-card="">
      <header className="app-runtime-head">
        <div>
          <RunVersionBadge run={snapshot} />
          <h2>
            <Terminal className="mr-1.5 inline size-4 text-accent" aria-hidden="true" />
            运行与打包
          </h2>
          <Badge tone={termTone} dot>
            {termLabel}
          </Badge>
          {packager.state !== 'idle' && (
            <Badge tone={packTone} dot>
              {packLabel}
            </Badge>
          )}
          <Badge tone="neutral">{native ? "本机试运行包" : launcherModeLabels[scripts.launcherMode]}</Badge>
          {snapshot.generation && <code title={snapshot.commit + ' · ' + snapshot.revision}>#{snapshot.commit.slice(0, 8)}</code>}
        </div>
        <div className="studio-actions">
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新交付脚本状态"
            disabled={!!busy}
            onClick={() => void load(false)}
          >
            <RefreshCw className="size-4" aria-hidden="true" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!!busy}
            data-delivery-action="open-folder"
            onClick={() => void handleOpenFolder('delivery')}
          >
            <FolderOpen className="size-3.5" aria-hidden="true" />
            打开交付目录
          </Button>
          {native ? (
            <Button size="sm" variant={native.state === 'running' ? 'secondary' : 'primary'}
              disabled={!!busy || !!runtimeBusy || !onManagedPreview}
              data-delivery-action="managed-preview"
              onClick={onManagedPreview}>
              {native.state === 'running' ? <AppWindow className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
              {nativeUrl ? '查看实时预览' : nativeAction}
            </Button>
          ) : termActive ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy === 'terminal'}
              data-delivery-action="terminal-stop"
              onClick={() => void handleStopTerminal()}
            >
              <Square className="size-3.5" aria-hidden="true" />
              {busy === 'terminal' ? '停止中…' : '停止终端预览'}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={!!busy || !scripts.canPreview}
              title={scripts.canPreview ? `在系统终端运行 ${scripts.currentScript} 并预览` : scripts.reason}
              data-delivery-action="terminal-start"
              onClick={() => void handleStartTerminal()}
            >
              <Play className="size-3.5" aria-hidden="true" />
              {busy === 'terminal' ? '启动终端中…' : '运行预览'}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={!!busy || packing || !packager.supported}
            title={packager.supported ? packager.strategyLabel : packager.reason}
            aria-label={packing ? "正在打包" : packager.strategy === "verified-windows" ? "打包 Windows 桌面应用" : "npm 一键打包桌面端"}
            data-delivery-action="package"
            onClick={() => void handlePackage()}
          >
            <Package className="size-3.5" aria-hidden="true" />
            {packing ? '打包中…' : '打包桌面版'}
          </Button>
        </div>
      </header>

      <details>
        <summary className="cursor-pointer text-sm text-muted">启动脚本与打包方式</summary>
      <div className="delivery-scripts-strip" aria-label="交付启动脚本">
        <div className="delivery-script-pill" data-active-platform={isMacHost}>
          <Monitor className="size-3.5" aria-hidden="true" />
          <span>macOS 脚本</span>
          <code>{scripts.mac ?? '未生成'}</code>
          {isMacHost && <Badge tone="blue">当前系统</Badge>}
        </div>
        <div className="delivery-script-pill" data-active-platform={isWinHost}>
          <Monitor className="size-3.5" aria-hidden="true" />
          <span>Windows 脚本</span>
          <code>{scripts.windows ?? '未生成'}</code>
          {isWinHost && <Badge tone="blue">当前系统</Badge>}
        </div>
        <div className="delivery-script-pill">
          <Package className="size-3.5" aria-hidden="true" />
          <span>桌面打包</span>
          <span className="text-muted">{packager.strategyLabel}</span>
        </div>
      </div>
      {native && <p className="app-runtime-note">源交付目录与已核验本机运行包分开保存；本机入口：<code>start.bat</code> · <code>deployment/trial/launch.py</code>。</p>}

      </details>
      {native ? <p className="app-runtime-note">
        已核验本机运行包及当前交付版本。{nativeUrl ? '实际应用已在下方运行，统一通过实时预览控制。' : '请在应用运行区查看当前状态或授权启动。'}
        {packager.strategy === 'verified-windows' ? '可独立打包为 Windows 应用，不影响当前预览。目标电脑需要 Python 及锁定依赖。' : !packager.supported && (packager.reason || '该交付未提供可核验的桌面打包方式。')}
      </p> : scripts.reason && !scripts.canPreview && <Notice tone="warning">{scripts.reason}</Notice>}
      {!packager.supported && packager.reason && (scripts.canPreview || (!native && packager.mode === 'fullstack')) && (
        <Notice tone="warning">{packager.reason}</Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {terminal.error && <Notice tone="error">{terminal.error}</Notice>}
      {packager.error && <Notice tone="error">{packager.error}</Notice>}

      {terminal.state === 'starting' && (
        <Notice tone="loading">
          正在运行 <code>{terminal.script ?? scripts.currentScript}</code>，等待服务就绪…
        </Notice>
      )}

      {liveUrl && (
        <section className="app-live" aria-label="终端脚本实时预览" data-terminal-preview-frame="">
          <header>
            <strong>
              <AppWindow className="mr-1 inline size-3.5" aria-hidden="true" />
              终端脚本 Web 预览
            </strong>
            <code>{liveUrl}</code>
            {terminal.targetUrl && (
              <span className="text-xs text-muted">终端服务：{terminal.targetUrl}</span>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label="刷新终端预览页面"
              onClick={() => setFrameKey((n) => n + 1)}
            >
              <RefreshCw aria-hidden="true" className="size-3.5" />
            </Button>
            {desktop ? (
              <Button
                variant="secondary"
                size="sm"
                data-delivery-action="terminal-open"
                onClick={async () => {
                  try {
                    setOpenErr(!(await desktop.openAppPreview?.(snapshot.runId, terminal.sessionId!)));
                  } catch {
                    setOpenErr(true);
                  }
                }}
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
                浏览器打开
              </Button>
            ) : (
              <a
                href={liveUrl}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                data-delivery-action="terminal-open"
                className={buttonStyles({ size: 'sm', variant: 'secondary' })}
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
                浏览器打开
              </a>
            )}
          </header>
          {openErr && <Notice tone="warning">无法在系统浏览器打开，请核对终端服务是否仍在运行。</Notice>}
          <iframe
            key={frameKey}
            data-terminal-live-iframe=""
            title="交付脚本实时预览"
            src={liveUrl}
            referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-forms allow-same-origin"
            allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'"
          />
        </section>
      )}

      {packager.state === 'packaging' && (
        <Notice tone="loading">
          <progress className="mr-2 h-1.5 max-w-full accent-accent" aria-label="正在打包桌面应用" />
          正在执行 <strong>{packager.strategyLabel}</strong>。{packager.strategy === 'verified-windows' ? '正在核验并生成独立桌面应用，原预览可继续使用。' : '首次打包可能需要准备 Electron 工具。'}
          {packager.logs.length>0 && <p className="mt-1 truncate text-xs" role="status">{packager.logs.at(-1)?.text}</p>}
        </Notice>
      )}

      {packager.state === 'completed' && packager.artifactPath && (
        <div className="delivery-package-result" data-delivery-package-result="">
          <div>
            <strong>桌面端程序已打包完成</strong>
            {packager.launcherPath && <p>固定启动入口 · <code>{packager.launcherPath}</code> · 已覆盖更新，下次双击启动当前版。</p>}
            <p>
              成品路径：<code>{packager.artifactPath}</code>
              {packager.zipPath && (
                <>
                  {' · '}压缩包：<code>{packager.zipPath}</code>
                </>
              )}
            </p>
          </div>
          <div className="studio-actions">
            <Button
              size="sm"
              variant="primary"
              disabled={!!busy}
              data-delivery-action="launch-packaged"
              onClick={() => void handleLaunchPackaged()}
            >
              <Rocket className="size-3.5" aria-hidden="true" />
              启动桌面程序
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!!busy}
              data-delivery-action="open-package-folder"
              onClick={() => void handleOpenFolder('package')}
            >
              <FolderOpen className="size-3.5" aria-hidden="true" />
              打开安装包目录
            </Button>
          </div>
        </div>
      )}

      {(terminal.logs.length > 0 || packager.logs.length > 0) && (
        <div className="delivery-logs-stack">
          <MiniLogView title="终端运行日志" logs={terminal.logs} />
          <MiniLogView title={packager.strategy === "verified-windows" ? "桌面打包日志" : "npm 桌面打包日志"} logs={packager.logs} />
        </div>
      )}
    </Card>
  );
}
