import { BrandMark } from './BrandMark';
import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { WorkspaceLoading } from '../ui/WorkspaceLoading';
import { SidebarSplitter } from './SidebarSplitter';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { useWorkspaceShortcuts, WorkspaceShortcuts } from './WorkspaceShortcuts';
import './desktop-chrome.css';

declare global {
  interface Window {
    orchestratorDesktop?: {
      openLocalDelivery?: (runId:string,revision:string)=>Promise<boolean>;
      isDesktop: true;
      getSidebarWidth?: () => Promise<number | null>;
      setSidebarWidth?: (width: number) => Promise<void>;
      windowChrome?: 'windows-overlay' | 'native';
      pickDirectory: () => Promise<{ picked: boolean; path: string }>;
    };
  }
}

export function AppShell() {
  const { pathname } = useLocation();
  const shortcuts = useWorkspaceShortcuts();
  const isRunDetail = /^\/runs\/[^/]+\/?$/.test(pathname);

  const windowsChrome = typeof window !== 'undefined'
    && window.orchestratorDesktop?.windowChrome === 'windows-overlay';

  return (
    <div className="studio-shell min-h-screen bg-canvas" data-window-chrome={windowsChrome ? 'windows' : undefined}>
      {windowsChrome ? (
        // Electron paints the native buttons to the right of this draggable region.
        <div className="studio-titlebar" aria-hidden="true">
          <div className="studio-titlebar-drag">
            <BrandMark className="size-4 shrink-0" />
            <span className="truncate">Workflow Orchestrator</span>
          </div>
        </div>
      ) : null}
      <a href="#workspace-content" className="studio-skip sr-only rounded-lg bg-surface p-2 text-accent focus:not-sr-only focus:fixed focus:left-4 focus:top-4">跳到主要内容</a>
      <Sidebar openShortcuts={shortcuts.open} />
      <SidebarSplitter />
      <div className="studio-shell-body">
        {isRunDetail ? null : <Topbar openShortcuts={shortcuts.open} />}
        <main
          id="workspace-content"
          tabIndex={-1}
          className={
            isRunDetail
              ? 'min-h-screen'
              : 'min-h-[calc(100vh-56px)]'
          }
        >
          <Suspense fallback={<WorkspaceLoading label="正在打开工作区…" />}>
            <Outlet />
          </Suspense>
        </main>
        <WorkspaceShortcuts {...shortcuts} />
      </div>
    </div>
  );
}
