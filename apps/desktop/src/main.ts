import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, screen, shell, systemPreferences } from 'electron';
import { launchBounds, launchScreenUrl } from './launch-screen';
import { bindProviderKeyBroker } from './provider-key-broker';
import { openNativeGlyph, type LaunchSurface } from './windows-glyph';
import { prepareWindowsCliPath, repairWindowsShortcuts, windowsAppId, windowsDisplayName, windowsIcon, windowsIconPath } from './windows-shell';


/**
 * 桌面壳 = **一个守护进程 + 一个窗口**。
 *
 * 为什么不在 Electron 主进程里直接 `buildApp()`：那是把 HTTP 服务塞进渲染宿主
 * 同一个进程。server 一旦卡住（长事务、同步解析、死锁），整个窗口跟着白屏，
 * 连「重启服务」的菜单都点不动。独立子进程还有个好处——它崩了能得到退出码，
 * 而不是把一个半死的主进程留在那里。
 *
 * 代价是启动方要自己找到「服务起在哪个端口」。约定是 `running.json`：
 * server 落真实地址，这里轮询读。比从 stdout 里抠端口可靠得多。
 */

/** 开发态与打包态下 server 入口的位置不同。 */
function resolveServerEntry(): string {
  /**
   * 打包后由 `prepare-resources.mjs` 铺到 `resources/server`，而入口在它的
   * `dist/` 下——`server/main.js` 在这里是不存在的，少那一层就只会在运行时
   * 弹「找不到 server 入口」。
   */
  const packaged = join(process.resourcesPath, 'server', 'dist', 'main.js');
  if (existsSync(packaged)) {
    return packaged;
  }
  // 开发态：apps/desktop/dist → 仓库根 → packages/server/dist
  return resolve(__dirname, '../../../packages/server/dist/main.js');
}

/** 前端产物目录，打包后在 `resources/web`。 */
function resolveWebRoot(): string | undefined {
  const packaged = join(process.resourcesPath, 'web');
  if (existsSync(join(packaged, 'index.html'))) {
    return packaged;
  }
  const local = resolve(__dirname, '../../../packages/web/dist');
  return existsSync(join(local, 'index.html')) ? local : undefined;
}

/**
 * 应用名要在 `app.getPath('userData')` **第一次被读之前**定下来。
 *
 * 默认取 `package.json` 的 `name`，而那是 `@orchestrator/desktop`——Electron
 * 会把它原样铺成目录名，于是数据落到 `%APPDATA%\@orchestrator\desktop\`。
 * 一个带 `@` 和作用域的目录名对用户毫无意义，也容易被误当成某个 npm 缓存。
 */
app.setName('WorkflowOrchestrator');

/**
 * 数据根目录：**`~/.workflow-orchestrator`**，与 server 自己解析出来的那个
 * 完全一致。
 *
 * 这里不再按 `app.isPackaged` 分叉。之前开发态读仓库 `data/`、打包后读
 * `userData`，结果是同一个项目两种入口看到两套历史——命令行有 24 个运行，
 * 桌面窗口里一个都没有。数据属于这台机器上的编排器，不属于某种启动方式。
 *
 * `AGENT_DATA_DIR` 仍可覆盖，且优先级最高。
 */
function resolveDataDir(): string {
  const explicit = process.env.AGENT_DATA_DIR?.trim();
  if (explicit) {
    return resolve(explicit);
  }
  return join(homedir(), '.workflow-orchestrator');
}

function runningFilePath(): string {
  return join(resolveDataDir(), 'running.json');
}

/** 等 `running.json` 出现且可用。返回服务 URL。 */
async function waitForServer(child: ChildProcess, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '超时';
  while (Date.now() < deadline) {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      throw new Error('编排器服务已退出，请查看终端里的 [server] 日志');
    }
    try {
      const raw = await readFile(runningFilePath(), 'utf8');
      const parsed = JSON.parse(raw) as { url?: unknown; port?: unknown; pid?: unknown };
      if (parsed.pid === child.pid && typeof parsed.port === 'number' &&
          Number.isInteger(parsed.port) && parsed.port > 0 && parsed.port <= 65535 &&
          parsed.url === `http://127.0.0.1:${parsed.port}`) {
        return parsed.url;
      }
      lastError = '正在等待桌面子进程写入本地运行地址';
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`编排器服务没有在 ${timeoutMs}ms 内就绪：${lastError}`);
}

let serverProcess: ChildProcess | undefined;
/** 主动退出中：用来压掉子进程非零退出时的错误弹窗。 */
let quittingOnPurpose = false;
let serverReady = false;
let mainWindow: BrowserWindow | undefined;
let startupWindow: LaunchSurface | undefined;

function desktopEnvironment() {
  if (process.platform !== 'darwin') return process.env;
  // Finder launches without the interactive shell's Homebrew and nvm setup.
  const home = homedir();
  const paths = new Set((process.env.PATH ?? '').split(':').filter(isAbsolute));
  const versions = join(home, '.nvm', 'versions', 'node');
  try {
    const latest = readdirSync(versions).filter(name => /^v\d+\.\d+\.\d+$/.test(name))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();
    if (latest) paths.add(join(versions, latest, 'bin'));
  } catch {
    // nvm is optional.
  }
  for (const path of ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')]) paths.add(path);
  return { ...process.env, PATH: [...paths].join(':') };
}

/**
 * 启动 server 子进程。
 *
 * 关键是 `ELECTRON_RUN_AS_NODE`：用 Electron 自带的 Node 跑它，用户机器上
 * 不需要另外装 Node。这也是参考实现在桌面版里普遍采用的办法——把运行时自带，
 * 而不是指望 PATH。
 */
function startServer(): ChildProcess {
  const entry = resolveServerEntry();
  if (!existsSync(entry)) {
    throw new Error(
      `找不到 server 入口：${entry}\n先跑一次 pnpm -r build，或者在打包配置里补上 server 产物`,
    );
  }

  const child = spawn(process.execPath, [entry], {
    cwd: dirname(entry),
    env: {
      ...desktopEnvironment(),
      // 让 Electron 以纯 Node 形态执行这个子进程
      ELECTRON_RUN_AS_NODE: '1',
      ORCHESTRATOR_DESKTOP_CREDENTIALS: '1',
      // 端口交给操作系统分配：不会和 Web 版、也不会和别的实例撞号
      PORT: '0',
      HOST: '127.0.0.1',
      AGENT_DATA_DIR: resolveDataDir(),
      /**
       * server 自己不知道前端产物在哪：它按「仓库根/packages/web/dist」溯源，
       * 那是开发态的布局。打包后前端在 `resources/web`，必须显式告诉它，
       * 否则服务起来了但 `GET /` 是 404。
       */
      ...(resolveWebRoot() === undefined ? {} : { AGENT_WEB_DIR: resolveWebRoot()! }),
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });

  bindProviderKeyBroker(child);

  // 子进程的输出必须有人接：pipe 满了会把它阻塞住
  child.stdout?.on('data', (chunk: Buffer) => {
    process.stdout.write(`[server] ${chunk.toString()}`);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    process.stderr.write(`[server] ${chunk.toString()}`);
  });
  child.on('error', (error) => {
    console.error('[server] 无法启动子进程', error);
  });
  child.on('exit', (code, signal) => {
    process.stdout.write(`[server] 退出 code=${String(code)} signal=${String(signal)}\n`);
    serverProcess = undefined;
    // 服务没了，窗口留着也没意义：告诉用户发生了什么，而不是让他对着白屏
    if (serverReady && code !== 0 && code !== null && !quittingOnPurpose) {
      void dialog.showMessageBox({
        type: 'error',
        title: '编排器服务已退出',
        message: `本地服务进程退出（code ${code}）。`,
        detail: '重新打开应用会再起一次。如果反复退出，看终端里的 [server] 日志。',
      });
    }
  });

  return child;
}

const WINDOWS_CHROME = {
  color: '#f7f9fc', // matches --color-shell in the renderer
  symbolColor: '#374151',
  height: 36,
};

function windowsChromeOptions(): Electron.TitleBarOverlayOptions {
  if (!nativeTheme.inForcedColorsMode) return WINDOWS_CHROME;
  // Keep Windows' selected High Contrast foreground/background, including custom themes.
  return {
    ...WINDOWS_CHROME,
    color: systemPreferences.getColor('window'),
    symbolColor: systemPreferences.getColor('window-text'),
  };
}

let rendererOrigin = '';
function verifyPreferenceCaller(event: Electron.IpcMainInvokeEvent) {
  const contents = mainWindow?.webContents;
  const frame = event.senderFrame;
  if (!contents || contents !== event.sender || !frame || frame !== contents.mainFrame ||
      new URL(frame.url).origin !== rendererOrigin) throw new Error('Untrusted preference caller');
}
// The public archive has its own origin, no desktop bridge and no live run store.
let archiveWindow: BrowserWindow | undefined;
let archiveChild: ChildProcess | undefined;
let openingArchive: Promise<void> | undefined;

async function openArchive() {
  if (archiveWindow && !archiveWindow.isDestroyed()) {
    archiveWindow.show();
    archiveWindow.focus();
    return;
  }
  const entry = join(dirname(resolveServerEntry()), 'portable-demo.js');
  const child = spawn(process.execPath, [entry], {
    cwd: app.isPackaged ? dirname(dirname(entry)) : resolve(__dirname, '../../..'),
    env: {
      ...desktopEnvironment(), ELECTRON_RUN_AS_NODE: '1',
      AGENT_DATA_DIR: resolveDataDir(),
      ORCHESTRATOR_ARCHIVE_OUTPUT: app.isPackaged ? app.getPath('userData') : undefined,
    },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    windowsHide: true,
  });
  archiveChild = child;
  let win: BrowserWindow | undefined;
  child.once('exit', () => {
    if (archiveChild === child) archiveChild = undefined;
    if (win && !win.isDestroyed()) win.destroy();
  });
  try {
    const port = await new Promise<number>((accept, reject) => {
      const timer = setTimeout(() => reject(new Error('展示服务启动超时')), 20000);
      child.once('error', err => { clearTimeout(timer); reject(err); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('展示服务已退出')); });
      child.once('message', (msg: { port?: number }) => {
        clearTimeout(timer);
        const value = msg?.port;
        if (value && Number.isInteger(value) && value > 0 && value <= 65535) accept(value);
        else reject(new Error('展示端口无效'));
      });
    });
    if (quittingOnPurpose) throw new Error('正在退出');
    const origin = 'http://127.0.0.1:' + port;
    win = new BrowserWindow({
      width: 1380, height: 880, title: '智慧图书馆 · 示例项目',
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (new URL(url).origin !== origin) event.preventDefault();
    });
    win.once('closed', () => {
      if (archiveWindow === win) archiveWindow = undefined;
      if (!quittingOnPurpose) void shutdown(child);
    });
    archiveWindow = win;
    await win.loadURL(origin + '/showcase');
  } catch (err) {
    if (win && !win.isDestroyed()) win.destroy();
    else await shutdown(child);
    throw err;
  }
}

ipcMain.handle('orchestrator:openLibraryExample', event => {
  verifyPreferenceCaller(event);
  return openingArchive ??= openArchive().finally(() => { openingArchive = undefined; });
});

ipcMain.handle('orchestrator:openLocalDelivery',async(event,runId:unknown,revision:unknown)=>{
  verifyPreferenceCaller(event);
  if(typeof runId!=='string'||!/^[-_a-zA-Z0-9]{1,128}$/.test(runId)||
    typeof revision!=='string'||!/^[-_a-zA-Z0-9]{1,128}$/.test(revision))return false;
  try{
    const response=await fetch(rendererOrigin+'/api/runs/'+encodeURIComponent(runId)+'/local-delivery?revision='+encodeURIComponent(revision),
      {redirect:'error',signal:AbortSignal.timeout(4000)});
    if(!response.ok)return false;
    const data=await response.json() as {path?:unknown;revision?:unknown};
    if(data.revision!==revision||typeof data.path!=='string'||!isAbsolute(data.path)||/^[\\/]{2}/.test(data.path))return false;
    const info=await lstat(data.path);
    return info.isDirectory()&&!info.isSymbolicLink()&&(await shell.openPath(data.path))==='';
  }catch{return false;}
});

const widthFile = () => join(app.getPath('userData'), 'sidebar-width.v1.json');
ipcMain.handle('orchestrator:getSidebarWidth', event => {
  verifyPreferenceCaller(event);
  try {
    const value: unknown = JSON.parse(readFileSync(widthFile(), 'utf8'));
    return typeof value === 'number' && Number.isInteger(value) && value >= 176 && value <= 352 ? value : null;
  } catch { return null; }
});
ipcMain.handle('orchestrator:setSidebarWidth', (event, value: unknown) => {
  verifyPreferenceCaller(event);
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid sidebar width');
  const path = widthFile();
  writeFileSync(path + '.tmp', String(Math.max(176, Math.min(352, Math.round(value)))), 'utf8');
  renameSync(path + '.tmp', path);
});

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Let the compositor animate the already-laid-out workbench. The native surface
// changes opacity only at the handoff, never once per animation frame.
async function revealWorkbench(win: BrowserWindow, splash: LaunchSurface) {
  // ready-to-show may precede did-finish-load. A renderer JS query here can
  // otherwise keep an already painted window hidden until every resource loads.
  let animate = false;
  try {
    const motion = systemPreferences.getAnimationSettings();
    animate = motion.shouldRenderRichAnimation && !motion.prefersReducedMotion;
  } catch { /* If the platform cannot report its preference, use a static handoff. */ }
  // Never hold a ready workbench for an animation or a late glyph process.
  if (win.isDestroyed() || quittingOnPurpose) return;
  const finishSplash = () => { if (!splash.isDestroyed()) splash.destroy(); };
  if (process.platform !== 'win32' || !animate || splash.isDestroyed() ||
      !splash.isVisible() || win.webContents.isLoadingMainFrame()) {
    win.show();
    if (animate && process.platform !== 'win32') win.webContents.send('orchestrator:launch-reveal');
    finishSplash(); return;
  }
  try {
    // Warm the composited layer while the native window is barely visible. Do not
    // spend any of the animation duration waiting for its first paint.
    win.setOpacity(.01);
    win.show();
    await Promise.race([
      win.webContents.executeJavaScript(`new Promise(resolve => {
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return resolve(false);
        if (!document.documentElement.hasAttribute('data-workflow-launch-started')) {
          document.documentElement.setAttribute('data-workflow-launch-prepare', '');
        }
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
      })`).catch(() => false),
      delay(100),
    ]);
    if (!win.isDestroyed()) win.webContents.send('orchestrator:launch-reveal');
  } finally {
    if (!win.isDestroyed()) win.setOpacity(1);
    finishSplash();
  }
}

function openLaunchWindow(): LaunchSurface {
  if (process.platform === 'win32') {
    const native = openNativeGlyph();
    if (native) { startupWindow = native; return native; }
    return { isDestroyed: () => true, isVisible: () => false, destroy() {}, focus() {} };
  }
  const splash = new BrowserWindow({
    ...launchBounds,
    frame: false,
    transparent: true,
    thickFrame: false,
    hasShadow: false,
    show: false,
    resizable: false,
    maximizable: false,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    title: 'Workflow Orchestrator · 启动中',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  splash.removeMenu();
  splash.setIgnoreMouseEvents(true);
  startupWindow = splash;
  splash.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  splash.webContents.on('will-navigate', (event) => event.preventDefault());
  splash.once('ready-to-show', () => {
    if (splash.isDestroyed() || mainWindow?.isVisible()) return;
    splash.showInactive();
  });
  splash.on('closed', () => {
    if (startupWindow === splash) startupWindow = undefined;
    if (!serverReady && !quittingOnPurpose) app.quit();
  });
  void splash.loadURL(launchScreenUrl()).catch(() => {
    // Failure to paint this cosmetic window must not prevent starting the workbench.
  });
  return splash;
}

function createWindow(url: string, splash?: LaunchSurface): void {
  rendererOrigin = new URL(url).origin;
  const useWindowsChrome = process.platform === 'win32';
  const workArea = useWindowsChrome && splash ? screen.getPrimaryDisplay().workArea : undefined;
  const width = Math.min(1440, workArea?.width ?? 1440);
  const height = Math.min(900, workArea?.height ?? 900);
  mainWindow = new BrowserWindow({
    width, height,
    ...(workArea ? {
      x: workArea.x + Math.round((workArea.width - width) / 2),
      y: workArea.y + Math.round((workArea.height - height) / 2),
    } : {}),
    minWidth: Math.min(960, width),
    minHeight: Math.min(640, height),
    show: !splash,
    title: 'Workflow Orchestrator',
    backgroundColor: '#f6f8fb',
    // Keep the native frame, controls, and Windows resize/snap behavior.
    ...(useWindowsChrome ? {
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: windowsChromeOptions(),
      icon: windowsIcon(),
    } : {}),
    webPreferences: {
      // 渲染进程只跑我们自己的 Web 应用，不需要 Node 能力
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: join(__dirname, 'preload.js'),
    },
  });

  if (useWindowsChrome) {
    const window = mainWindow;
    // The native system menu (Alt+Space) still works; only Electron's app menu is removed.
    window.removeMenu();
    if (app.isPackaged && existsSync(windowsIconPath())) window.setAppDetails({
      appId: windowsAppId,
      appIconPath: windowsIconPath(),
      appIconIndex: 0,
      relaunchCommand: '"' + process.execPath + '"',
      relaunchDisplayName: windowsDisplayName,
    });
    const updateChrome = () => window.setTitleBarOverlay(windowsChromeOptions());
    nativeTheme.on('updated', updateChrome);
    window.once('closed', () => nativeTheme.removeListener('updated', updateChrome));
  }

  mainWindow.on('closed', () => {
    mainWindow = undefined;
  });

  // 外链一律交给系统浏览器：应用窗口里不该能导航到任意站点
  mainWindow.webContents.setWindowOpenHandler(({ url: target, referrer }) => {
    try {
      const resolved = new URL(target);
      // App preview uses the checked IPC bridge, never a popup from its iframe.
      if (new URL(referrer.url).origin === rendererOrigin &&
          (resolved.protocol === 'https:' || resolved.protocol === 'http:') &&
          resolved.hostname !== '127.0.0.1' && resolved.hostname !== 'localhost' &&
          resolved.hostname !== '[::1]') {
        void shell.openExternal(resolved.href).catch(() => {});
      }
    } catch { /* malformed or untrusted external request */ }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, target) => {
    try { if (new URL(target).origin === rendererOrigin) return; } catch { /* block */ }
    event.preventDefault();
  });
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault());
  const rendererIsWorkbench = (url: string) => {
    try { return new URL(url).origin === rendererOrigin; } catch { return false; }
  };
  mainWindow.webContents.session.setPermissionCheckHandler((contents, _permission, origin) =>
    contents === mainWindow?.webContents && rendererIsWorkbench(origin));
  mainWindow.webContents.session.setPermissionRequestHandler((contents, _permission, decide, details) =>
    decide(contents === mainWindow?.webContents && details.isMainFrame &&
      rendererIsWorkbench(details.requestingUrl)));

  const window = mainWindow;
  if (splash) {
    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) void revealWorkbench(window, splash).catch(() => {
        if (!window.isDestroyed() && !quittingOnPurpose) window.show();
        if (!splash.isDestroyed()) splash.destroy();
      });
    });
  }
  void window.loadURL(url).catch(async () => {
    if (window.isDestroyed() || quittingOnPurpose) return;
    if (splash && !splash.isDestroyed()) splash.destroy();
    await dialog.showMessageBox({
      type: 'error',
      title: '无法打开工作台',
      message: '本地服务已启动，但工作台页面未能加载。请关闭应用后重试。',
    });
    app.quit();
  });
}

/** 目录选择走系统对话框：Web 版那套 PowerShell 弹窗在桌面版里是多余的。 */
ipcMain.handle('orchestrator:openAppPreview', async (event, runId: unknown, sessionId: unknown) => {
  verifyPreferenceCaller(event);
  if (typeof runId !== 'string' || !/^[-_a-zA-Z0-9]{1,128}$/.test(runId) ||
      typeof sessionId !== 'string' || !/^[-_a-zA-Z0-9]{1,128}$/.test(sessionId)) return false;
  const openLoopback = async (candidate: unknown) => {
    if (typeof candidate !== 'string') return false;
    const url = new URL(candidate);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
        url.origin === rendererOrigin || url.username || url.password) return false;
    await shell.openExternal(url.href);
    return true;
  };
  try {
    const response = await fetch(rendererOrigin + '/api/runs/' + encodeURIComponent(runId) + '/app-runtime',
      { redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (response.ok) {
      const data = await response.json() as { runId?: unknown; state?: unknown; sessionId?: unknown; url?: unknown };
      if (data.runId === runId && data.sessionId === sessionId && data.state === 'running') {
        return await openLoopback(data.url);
      }
    }
    const actionsResponse = await fetch(rendererOrigin + '/api/runs/' + encodeURIComponent(runId) + '/delivery-actions',
      { redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (actionsResponse.ok) {
      const actions = await actionsResponse.json() as {
        runId?: unknown;
        terminal?: { state?: unknown; sessionId?: unknown; url?: unknown };
      };
      if (actions.runId === runId && actions.terminal?.sessionId === sessionId && actions.terminal?.state === 'running') {
        return await openLoopback(actions.terminal.url);
      }
    }
    return false;
  } catch { return false; }
});

ipcMain.handle('orchestrator:pickDirectory', async (event) => {
  verifyPreferenceCaller(event);
  if (!mainWindow) {
    return { picked: false, path: '' };
  }
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择 Agent 干活的目标目录',
    properties: ['openDirectory', 'createDirectory'],
  });
  const first = result.filePaths[0];
  if (result.canceled || first === undefined) {
    return { picked: false, path: '' };
  }
  return { picked: true, path: first };
});

const isPackagedWindows = process.platform === 'win32' && app.isPackaged;
if (isPackagedWindows) {
  app.setAppUserModelId(windowsAppId);
  prepareWindowsCliPath();
}

// Shortcut maintenance is explicit and does not start a workbench, helper, or server.
if (isPackagedWindows && process.argv.includes('--repair-windows-shortcuts')) {
  void app.whenReady().then(() => {
    try { repairWindowsShortcuts(); app.exit(0); }
    catch (error) { console.error(error); app.exit(1); }
  }).catch(() => app.exit(1));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    } else if (startupWindow && !startupWindow.isDestroyed() && startupWindow.isVisible()) {
      startupWindow.focus();
    }
  });

  void app.whenReady().then(async () => {
    try {
      const splash = openLaunchWindow();
      const child = startServer();
      serverProcess = child;
      const url = await waitForServer(child, 30_000);
      if (quittingOnPurpose) return;
      serverReady = true;
      createWindow(url, splash.isDestroyed() ? undefined : splash);
    } catch (error) {
      if (quittingOnPurpose) return;
      if (process.platform === 'win32' && startupWindow && !startupWindow.isDestroyed()) startupWindow.destroy();
      await dialog.showMessageBox({
        type: 'error',
        title: '启动失败',
        message: error instanceof Error ? error.message : String(error),
      });
      app.quit();
    }

    app.on('activate', () => {
      // macOS：点 dock 图标且没窗口时重开一个
      const child = serverProcess;
      if (child && mainWindow === undefined) {
        void waitForServer(child, 10_000)
          .then((url) => {
            if (mainWindow === undefined) createWindow(url);
          })
          .catch(() => {});
      }
    });
  });
}

/**
 * 关停顺序：先让 server 自己退出（它会按既定顺序断 HTTP、清登记、放锁），
 * 等不到再强杀。
 *
 * 反过来先杀进程会留下没释放的锁与半截 journal，下一次启动就得靠人工删锁文件。
 */
let stopping = false;
async function shutdown(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((done) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // 已经没了
      }
      done();
    }, 5_000);
    child.once('exit', () => {
      clearTimeout(timer);
      done();
    });
    // Windows SIGTERM is an abrupt termination. Closing our private IPC
    // channel instead lets the server stop SSE and release its own data lock.
    try {
      if (child.connected) child.disconnect();
      else if (process.platform !== 'win32') child.kill('SIGTERM');
    } catch {
      // The server may be exiting concurrently. Keep the hard deadline.
    }
  });
}

app.on('window-all-closed', () => {
  // macOS 惯例是窗口关掉应用不退；但我们的服务跟着窗口走，退了才不留孤儿
  // Destroying the last splash inside before-quit must not re-enter app.quit().
  if (process.platform !== 'darwin' && !quittingOnPurpose) {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  quittingOnPurpose = true;
  if (startupWindow && !startupWindow.isDestroyed()) startupWindow.destroy();
  if (!serverProcess && !archiveChild) return;
  event.preventDefault();
  // A second close request must not skip the first one's cleanup or run it twice.
  if (stopping) return;
  stopping = true;
  void Promise.all([serverProcess, archiveChild].map(child => child && shutdown(child))).then(() => {
    archiveChild = undefined;
    serverProcess = undefined;
    app.quit();
  });
});
