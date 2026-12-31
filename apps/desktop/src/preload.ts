import { contextBridge, ipcRenderer } from 'electron';

/**
 * 渲染进程能用到的东西，只有**明确列在这里**的这些。
 *
 * `contextIsolation: true` + 白名单式桥接，是为了让 Web 应用即使被注入了
 * 第三方脚本，也拿不到 Node 能力。桥接只提供窗口样式标识及系统目录对话框。
 */
const bridge = {
  /** 是否是桌面壳。前端据此决定「浏览…」按钮走哪个实现。 */
  isDesktop: true as const,
  openLibraryExample: (): Promise<void> => ipcRenderer.invoke('orchestrator:openLibraryExample'),
  openAppPreview: (runId: string, sessionId: string): Promise<boolean> =>
    ipcRenderer.invoke('orchestrator:openAppPreview', runId, sessionId),
  openLocalDelivery: (runId:string,revision:string):Promise<boolean> =>
    ipcRenderer.invoke('orchestrator:openLocalDelivery',runId,revision),
  getSidebarWidth: (): Promise<number | null> => ipcRenderer.invoke('orchestrator:getSidebarWidth'),
  setSidebarWidth: (width: number): Promise<void> => ipcRenderer.invoke('orchestrator:setSidebarWidth', width),
  /** Renderer draws the draggable strip only when the native Windows overlay is enabled. */
  windowChrome: process.platform === 'win32' ? 'windows-overlay' as const : 'native' as const,

  /**
   * 打开系统目录选择框。
   *
   * 返回结构与 HTTP 版 `/api/fs/pick-directory` 一致（`{ picked, path }`），
   * 前端不用为两条路写两套分支——这是刻意的：同一份 UI 在浏览器和桌面里
   * 行为一样，只有「谁来弹窗」不同。
   */
  pickDirectory: (): Promise<{ picked: boolean; path: string }> =>
    ipcRenderer.invoke('orchestrator:pickDirectory') as Promise<{
      picked: boolean;
      path: string;
    }>,
};

// One-way, cosmetic handoff; it exposes no extra capability to page scripts.
ipcRenderer.once('orchestrator:launch-reveal', () => {
  const page = document.documentElement;
  if (!page) return;
  page.setAttribute('data-workflow-launch-started', '');
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    page.setAttribute('data-workflow-launch-reveal', '');
  }
  page.removeAttribute('data-workflow-launch-prepare');
  if (!page.hasAttribute('data-workflow-launch-reveal')) return;
  // Drop the composited layer immediately after the launch, even if motion settings changed.
  const clear = () => {
    page.removeAttribute('data-workflow-launch-reveal');
    document.removeEventListener('animationend', ended);
  };
  const ended = (event: AnimationEvent) => {
    if (event.animationName === 'workflow-launch-unfold') clear();
  };
  document.addEventListener('animationend', ended);
  window.setTimeout(clear, 440);
});

contextBridge.exposeInMainWorld('orchestratorDesktop', bridge);

export type OrchestratorDesktopBridge = typeof bridge;
