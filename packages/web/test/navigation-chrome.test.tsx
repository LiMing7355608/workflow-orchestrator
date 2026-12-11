import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Topbar } from '../src/components/layout/Topbar';
import { navigation, routeLabel, routeSection } from '../src/components/layout/navigation';

const fixture = vi.hoisted(() => ({ runner: null as string | null, actor: '检测用审批人' }));
vi.mock('../src/lib/use-api', () => ({ useApiResource: () => ({ data: fixture.runner ? { runner: fixture.runner } : null, loading: false, reload() {} }) }));
vi.mock('../src/lib/identity-store', () => ({ useIdentity: (get: (s: typeof fixture) => string) => get(fixture) }));

describe('application chrome', () => {
  it('organizes workflow and management destinations without hiding mobile destinations', () => {
    expect(navigation.map(group => group.items.map(item => item.to))).toEqual([
      ['/', '/meetings', '/proposals', '/runs'], ['/agents', '/settings'],
    ]);
    expect(new Set(navigation.flatMap(group => group.items.map(item => item.short))).size).toBe(6);
    expect(routeSection('/new')).toBe('工作流程');
    expect(routeSection('/meetings/example')).toBe('工作流程');
    expect(routeSection('/agents')).toBe('管理');
    expect(routeSection('/missing')).toBeUndefined();
    expect(routeLabel('/runs/123')).toBe('运行详情');
  });

  it('identifies source and actor without a pretend account menu or duplicate visible name', () => {
    const render = (route:string) => renderToStaticMarkup(<StaticRouter location={route}><Topbar openShortcuts={() => {}} /></StaticRouter>);
    fixture.runner = null;
    const demo = render('/settings');
    expect(demo).toContain('本地服务未连接');
    expect(demo).not.toContain('演示数据');
    expect(demo.match(/>检测用审批人</g)).toHaveLength(1);
    expect(demo).toContain('aria-label="快速跳转" aria-haspopup="dialog"');
    expect(demo.match(/<button/g)).toHaveLength(1);
    expect(demo).toContain('<span class="studio-actor"');
    fixture.runner = 'mock';
    expect(render('/new')).toContain('本地服务 · 回放模式');
    fixture.runner = 'real';
    const live = render('/new');
    expect(live).toContain('本地服务已连接');
    expect(live).not.toContain('演示数据');
    expect(live).not.toContain('href="/new"');
  });
});
