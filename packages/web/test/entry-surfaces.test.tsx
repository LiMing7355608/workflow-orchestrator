import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HomePage } from '../src/pages/HomePage';
import { NewRunPage } from '../src/pages/NewRunPage';
import { RunRecordsPage } from '../src/pages/RunRecordsPage';
import { fetchRuns } from '../src/lib/api';
import { seedRuns } from '../src/data/seed';

const fixture = vi.hoisted(() => ({ empty: false }));
vi.mock('../src/lib/use-api', () => ({
  useLiveRefresh() {},
  useApiResource(loader: unknown, fallback: unknown) {
    return { data: loader === fetchRuns ? (fixture.empty ? [] : seedRuns) : fallback, source: 'live', loading: false, reload() {} };
  },
}));

describe('entry surfaces', () => {
  beforeEach(() => { fixture.empty = false; });

  it('exposes keyboard-navigable links matching the three dashboard counts', () => {
    const home = renderToStaticMarkup(<StaticRouter location="/"><HomePage /></StaticRouter>);
    for (const status of ['running', 'waiting_for_boss', 'completed']) {
      expect(home).toContain('href="/runs?status=' + status + '"');
    }
  });

  it('keeps an empty workspace actionable without offering a useless filter reset', () => {
    fixture.empty = true;
    const records = renderToStaticMarkup(<StaticRouter location="/runs"><RunRecordsPage /></StaticRouter>);
    expect(records).toContain('还没有运行记录');
    expect(records).not.toContain('清除筛选');
    expect(records).toContain('href="/new"');
  });

  it('honours deep-linked status; unknown values safely show all records', () => {
    fixture.empty = true;
    const html = (status: string) => renderToStaticMarkup(<StaticRouter location={'/runs?status=' + status}><RunRecordsPage /></StaticRouter>);
    expect(html('running')).toContain('没有匹配的运行');
    expect(html('running')).toContain('清除筛选');
    expect(html('not-a-status')).toContain('还没有运行记录');
  });

  it('prioritizes goal then required path with template and role configuration progressively disclosed',()=>{
    const markup=(url:string)=>renderToStaticMarkup(<StaticRouter location={url}><NewRunPage/></StaticRouter>);
    const plain=markup('/new');
    expect(plain.indexOf('data-new-run-goal')).toBeLessThan(plain.indexOf('data-new-run-destination'));
    expect(plain.indexOf('data-new-run-destination')).toBeLessThan(plain.indexOf('data-new-run-templates'));
    expect(plain).toMatch(/<input[^>]*required[^>]*data-new-run-destination/);
    for(const id of ['templates','models','settings'])expect(plain.match(new RegExp('<details[^>]*data-new-run-'+id+'[^>]*>'))?.[0]).not.toContain('open=""');
    expect(markup('/new?template=missing')).toMatch(/<details[^>]*data-new-run-templates[^>]*open=""/);
    expect(plain).toContain('当前角色分配');
    expect(plain.match(/data-run-assignment=/g)).toHaveLength(3);
    expect(plain.match(/agent-brand-avatar/g)).toHaveLength(3);
    expect(plain).toContain('均衡拆解');
    expect(plain).toMatch(/最多 .*2.* 个并行/);
    expect(plain).toContain('审查轮次建议');
    expect(plain).toContain('不是强制上限');
  });

  it('shows a real prerequisite and does not claim an unavailable template is ready', () => {
    const intake = renderToStaticMarkup(<StaticRouter location="/new?template=missing"><NewRunPage /></StaticRouter>);
    expect(intake).toContain('启动前核对');
    expect(intake).toContain('请选择可用的工作流模板。');
    expect(intake).toMatch(/data-new-run-destination="" aria-invalid="false"/);
    expect(intake).not.toContain('配置已就绪，可以创建本次运行。');
  });
});