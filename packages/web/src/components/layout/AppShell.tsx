import { CompanionHost, WorkspaceCompanion } from './WorkspaceCompanion';
import { BrandMark } from './BrandMark';
import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { WorkspaceLoading } from '../ui/WorkspaceLoading';
import { SidebarSplitter } from './SidebarSplitter';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { useWorkspaceShortcuts, WorkspaceShortcuts } from './WorkspaceShortcuts';
import { InboxContext, useInboxData } from '../home/WorkbenchInbox';
import { RunListContext, useRunListSource } from '../../lib/run-list-source';
import { GlobalInbox, useGlobalInbox } from './GlobalInbox';
import './desktop-chrome.css';
import './compact-workspace.css';

declare global {
  interface Window {
    orchestratorDesktop?: {
      openAppPreview?: (runId: string, sessionId: string) => Promise<boolean>;
      openLibraryExample?: () => Promise<void>;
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
  const runList = useRunListSource();
  const inbox = useInboxData(runList.runs, runList.source === 'live');
  const drawer = useGlobalInbox();
  const isRunDetail = /^\/runs\/[^/]+\/?$/.test(pathname);

  const windowsChrome = typeof window !== 'undefined'
    && window.orchestratorDesktop?.windowChrome === 'windows-overlay';

  return (
    <RunListContext.Provider value={runList}>
    <InboxContext.Provider value={{ data: inbox, open: drawer.open }}>
    <CompanionHost>
    <div className="studio-shell min-h-screen bg-canvas" data-window-chrome={windowsChrome ? 'windows' : undefined}>
      {windowsChrome ? (
        // Electron paints the native buttons to the right of this draggable region.
        <div className="studio-titlebar" aria-hidden="true">
          <div className="studio-titlebar-drag">
            <BrandMark className="studio-caption-mark" />
            <span className="truncate">Workflow Orchestrator</span>
          </div>
        </div>
      ) : null}
      <a href="#workspace-content" className="studio-skip sr-only rounded-lg bg-surface p-2 text-accent focus:not-sr-only focus:fixed focus:left-4 focus:top-4">跳到主要内容</a>
      <Sidebar companion={<WorkspaceCompanion />} showBrand={!windowsChrome} openShortcuts={shortcuts.open} openInbox={runList.source === 'demo' ? undefined : drawer.open}
        inboxCount={inbox.ready ? inbox.entries.length : undefined}
        runs={runList.source === 'demo' ? [] : runList.runs} />
      <SidebarSplitter />
      <div className="studio-shell-body">
        {typeof document!=='undefined'&&document.querySelector('meta[name="workflow-portable-showcase"]')&&
          <div data-portable-readonly className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 border-b border-line bg-subtle text-xs text-muted">
            <span>历史展示档案 · 只读 · 原运行与模型记录非本机执行</span><a href="/showcase" className="text-accent font-medium">展示入口</a>
          </div>}
        {isRunDetail ? null : <Topbar openShortcuts={shortcuts.open} />}
        <main
          id="workspace-content"
          tabIndex={-1}
          className={
            isRunDetail
              ? 'min-h-screen'
              : 'min-h-[calc(100dvh-var(--studio-topbar)-var(--studio-bottom-nav))]'
          }
        >
          <Suspense fallback={<WorkspaceLoading label="正在打开工作区…" />}>
            <Outlet />
          </Suspense>
        </main>
        <WorkspaceShortcuts {...shortcuts} />
        <GlobalInbox data={inbox} state={drawer} reload={runList.reload} />
      </div>
    </div>
    </CompanionHost>
    </InboxContext.Provider>
    </RunListContext.Provider>
  );
}
