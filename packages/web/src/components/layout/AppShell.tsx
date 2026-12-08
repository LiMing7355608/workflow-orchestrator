import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Notice } from '../ui/Workspace';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

export function AppShell() {
  const { pathname } = useLocation();
  const isRunDetail = /^\/runs\/[^/]+\/?$/.test(pathname);

  return (
    <div className="studio-shell min-h-screen bg-canvas">
      <a href="#workspace-content" className="studio-skip sr-only rounded-lg bg-surface p-2 text-accent focus:not-sr-only focus:fixed focus:left-4 focus:top-4">跳到主要内容</a>
      <Sidebar />
      <div className="studio-shell-body">
        {isRunDetail ? null : <Topbar />}
        <main
          id="workspace-content"
          tabIndex={-1}
          className={
            isRunDetail
              ? 'min-h-screen'
              : 'min-h-[calc(100vh-56px)]'
          }
        >
          <Suspense fallback={<div className="studio-page"><Notice tone="loading">正在打开工作区…</Notice></div>}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}
