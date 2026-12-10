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

contextBridge.exposeInMainWorld('orchestratorDesktop', bridge);

export type OrchestratorDesktopBridge = typeof bridge;
