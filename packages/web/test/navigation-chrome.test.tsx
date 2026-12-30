import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Sidebar, sidebarRuns, SidebarSession } from '../src/components/layout/Sidebar';
import { seedRuns } from '../src/data/seed';
import { Topbar } from '../src/components/layout/Topbar';
import { WorkspaceShortcuts, useWorkspaceShortcuts } from '../src/components/layout/WorkspaceShortcuts';
import { Button } from '../src/components/ui/Button';
import { navigation, routeLabel, routeSection, routeSectionParent } from '../src/components/layout/navigation';

// Rendering the sidebar to HTML does not measure its animated marker.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, useLayoutEffect: react.useEffect };
});

const fixture = vi.hoisted(() => ({ runner: null as string | null, actor: '检测用审批人' }));
vi.mock('../src/lib/use-api', () => ({ useApiResource: () => ({ data: fixture.runner ? { runner: fixture.runner } : null, loading: false, reload() {} }) }));
vi.mock('../src/lib/identity-store', () => ({ useIdentity: (get: (s: typeof fixture) => string) => get(fixture) }));

describe('application chrome', () => {
  it('organizes workflow and management destinations without hiding mobile destinations', () => {
    expect(navigation.map(group => group.items.map(item => item.to))).toEqual([
      ['/', '/meetings', '/proposals', '/documents', '/runs', '/preview'], ['/agents', '/settings'],
    ]);
    expect(new Set(navigation.flatMap(group => group.items.map(item => item.short))).size).toBe(8);
    expect(routeLabel('/documents')).toBe('项目文档');
    expect(routeLabel('/preview')).toBe('运行与预览');
    expect(routeLabel('/settings')).toBe('网页 API');
    expect(routeSection('/new')).toBe('工作流程');
    expect(routeSection('/meetings/example')).toBe('工作流程');
    expect(routeSection('/agents')).toBe('管理');
    expect(routeSection('/missing')).toBeUndefined();
    expect(routeLabel('/runs/123')).toBe('运行详情');
  });

  it('uses the top breadcrumb as the meeting detail parent without redirecting unrelated routes', () => {
    expect(routeSectionParent('/meetings/abc')).toBe('/meetings');
    expect(routeSectionParent('/meetings/abc/')).toBe('/meetings');
    for (const pathname of ['/meetings','/runs/abc','/runs/abc/compare','/documents','/settings','/']) expect(routeSectionParent(pathname)).toBeUndefined();
    const render = (location:string) => renderToStaticMarkup(<StaticRouter location={location}><Topbar openShortcuts={()=>{}} /></StaticRouter>);
    const detail=render('/meetings/abc?tab=flow');
    expect(detail).toContain('aria-label="工作流程：返回会议协作列表"');
    expect(detail).toContain('href="/meetings"');
    expect(detail).toContain('aria-label="面包屑导航"');
    expect(detail).toContain('aria-current="page"');
    for(const pathname of ['/meetings','/runs/abc','/settings'])expect(render(pathname)).not.toContain('studio-breadcrumb-back');
  });

  it('moves service state and the real approval name out of the topbar into the sidebar', () => {
    const render = () => renderToStaticMarkup(<SidebarSession />);
    const top = renderToStaticMarkup(<StaticRouter location="/new"><Topbar openShortcuts={() => {}} /></StaticRouter>);
    expect(top).not.toMatch(/studio-actor|studio-source-indicator|检测用审批人|href="\/new"/);
    expect(top).toContain('aria-label="快速跳转" aria-haspopup="dialog"');
    fixture.runner = null;
    const offline = render();
    expect(offline).toContain('本地服务未连接');
    expect(offline.match(/>检测用审批人</g)).toHaveLength(1);
    expect(offline).toContain('data-live="false"');
    fixture.runner = 'mock';
    expect(render()).toContain('本地服务 · 回放模式');
    expect(render()).toContain('data-live="false"');
    fixture.runner = 'real';
    expect(render()).toContain('本地服务已连接');
    expect(render()).toContain('data-live="true"');
  });

  it('omits duplicate Windows branding without losing the home destination or primary action', () => {
    const rail = (showBrand: boolean) => renderToStaticMarkup(<StaticRouter location="/runs">
      <Sidebar runs={[]} showBrand={showBrand} openShortcuts={() => {}} />
    </StaticRouter>);
    expect(rail(true)).toContain('class="studio-brand"');
    const desktop = rail(false);
    expect(desktop).not.toMatch(/studio-brand|studio-project-mark|Orchestrator/);
    expect(desktop).toContain('aria-label="工作台"');
    expect(desktop).toContain('href="/"');
    expect(desktop).toContain('aria-label="新建运行"');
  });

  it('keeps one compact create action and names icon-only shortcuts', () => {
    const top = (location: string) => renderToStaticMarkup(<StaticRouter location={location}>
      <Topbar openShortcuts={() => {}} />
    </StaticRouter>);
    for (const route of ['/', '/runs', '/runs/', '/new']) {
      expect(top(route)).not.toContain('href="/new"');
      expect(top(route)).toContain('title="快速跳转 (Ctrl+K)"');
    }
    expect(top('/meetings')).toContain('href="/new"');
    expect(renderToStaticMarkup(<Button size="icon" aria-label="关闭窗口" />)).toContain('title="关闭窗口"');
    const hint = renderToStaticMarkup(<Button size="icon" aria-label="暂停" title="只暂停动画" />);
    expect(hint).toContain('title="只暂停动画"');
  });

  it('shows the Enter destination separately from the selected route', () => {
    function Palette() { return <WorkspaceShortcuts {...useWorkspaceShortcuts()} />; }
    const html = renderToStaticMarkup(<StaticRouter location="/meetings"><Palette /></StaticRouter>);
    expect(html.match(/data-quick-default=/g)).toHaveLength(1);
    expect(html).toContain('首项：新建运行');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).not.toMatch(/data-quick-default="true"[^>]+aria-current="page"/);
  });

  it('limits only the visible badge and retains the real number of pending items', () => {
    const html = renderToStaticMarkup(<StaticRouter>
      <Sidebar runs={[]} openShortcuts={() => {}} openInbox={() => true} inboxCount={123} />
    </StaticRouter>);
    expect(html).toContain('aria-description="123 项待处理"');
    expect(html).toContain('>99+<');
  });

  it('separates window pins from recent runs and omits stale or absent entries', () => {
    const runs = Array.from({ length: 7 }, (_, i) => ({ ...seedRuns[0]!, id: 'r' + i, updatedAt: String(i) }));
    const render = () => renderToStaticMarkup(<StaticRouter location="/runs/r0">
      <Sidebar runs={runs} openShortcuts={() => {}} />
    </StaticRouter>);
    try {
      vi.stubGlobal('sessionStorage', { getItem: () => '["r0","r0","removed","r1"]' });
      const markup = render();
      expect(markup).toContain('aria-controls="sidebar-fixed-runs"');
      expect(markup.match(/data-pinned="true"/g)).toHaveLength(2);
      expect(markup.match(/href="\/runs\/r0"/g)).toHaveLength(1);
      expect(markup.indexOf('data-run-pin="r1"')).toBeLessThan(markup.indexOf('>最近运行<'));
      expect(markup).not.toContain('removed');
      vi.stubGlobal('sessionStorage', { getItem: () => '["removed"]' });
      expect(render()).not.toContain('data-sidebar-pins');
    } finally { vi.unstubAllGlobals(); }
  });

  it('keeps pinned and current runs reachable without duplicating or reviving deleted records', () => {
    const runs = Array.from({ length: 7 }, (_, i) => ({ ...seedRuns[0]!, id: 'run-' + i, updatedAt: String(i) }));
    const rows = (pins: string[], path = '/') => sidebarRuns(runs, pins, path).map(run => run.id);
    expect(rows(['removed', 'run-0', 'run-0'], '/runs/run-1')).toEqual(['run-0','run-1','run-6','run-5','run-4','run-3']);
    expect(rows(['run-1'], '/runs/run-1')).toEqual(['run-1','run-6','run-5','run-4','run-3']);
    expect(rows([])).toEqual(['run-6','run-5','run-4','run-3']);
    expect(runs[0]?.id).toBe('run-0');
  });
});
