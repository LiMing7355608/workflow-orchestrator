import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HomePage } from '../src/pages/HomePage';
import { NewRunPage } from '../src/pages/NewRunPage';
import { RunRecordsPage } from '../src/pages/RunRecordsPage';
import { RecentRunItem } from '../src/components/home/RecentRunItem';
import { RunRecordRow } from '../src/components/runs/RunRecordRow';
import { seedRuns } from '../src/data/seed';

const fixture = vi.hoisted(() => ({ empty: false, offline: false }));
vi.mock('../src/lib/run-list-source', () => ({
  useRunListSource: () => ({
    runs: fixture.empty || fixture.offline ? [] : seedRuns,
    source: fixture.offline ? 'offline' : 'live',
    lastReadAt: fixture.offline ? undefined : 1,
    reload() {}, path: (url: string) => url,
  }),
}));
vi.mock('../src/lib/use-api', () => ({
  useLiveRefresh() {},
  useApiResource(_loader: unknown, fallback: unknown) {
    return { data: fallback, source: 'live', loading: false, reload() {} };
  },
}));

describe('entry surfaces', () => {
  beforeEach(() => { fixture.empty = false; fixture.offline = false; });

  it('exposes keyboard-navigable links matching the dashboard counts', () => {
    const home = renderToStaticMarkup(<StaticRouter location="/"><HomePage /></StaticRouter>);
    for (const status of ['running', 'waiting_for_boss', 'completed', 'failed', 'draft', 'paused']) {
      expect(home).toContain('href="/runs?status=' + status + '"');
    }
  });

  it('keeps an empty workspace actionable without offering a useless filter reset', () => {
    fixture.empty = true;
    const records = renderToStaticMarkup(<StaticRouter location="/runs"><RunRecordsPage /></StaticRouter>);
    expect(records).toContain('还没有运行记录');
    expect(records).not.toContain('record-labels');
    expect(records).not.toContain('清除筛选');
    expect(records.match(/href="\/new"/g)).toHaveLength(1);
  });

  it('keeps compact and expanded records consistent about failure stage and recovery', () => {
    const failed = { ...seedRuns[0]!, status: 'failed' as const, nodeCount: 4 };
    for (const Item of [RecentRunItem, RunRecordRow]) {
      const render = (run: typeof seedRuns[number]) =>
        renderToStaticMarkup(<StaticRouter><Item run={run} /></StaticRouter>);
      expect(render(failed)).toContain('执行受阻');
      expect(render({ ...failed, nodeCount: 0 })).toContain('拆解失败');
      expect(render({ ...failed, recoveryIssue: { kind: 'inconsistent-completion', eventNumber: 1 } })).toContain('恢复待核验');
    }
  });

  it('keeps first-load failure separate from a known empty workspace', () => {
    fixture.offline = true;
    const html = renderToStaticMarkup(<StaticRouter location="/runs"><RunRecordsPage /></StaticRouter>);
    expect(html).toContain('尚未读到本地数据');
    expect(html).not.toContain('还没有运行记录');
    expect(html).not.toContain('团队协作平台');
  });

  it('honours deep-linked status; unknown values safely show all records', () => {
    fixture.empty = true;
    const html = (status: string) => renderToStaticMarkup(<StaticRouter location={'/runs?status=' + status}><RunRecordsPage /></StaticRouter>);
    expect(html('running')).toContain('没有匹配的运行');
    expect(html('running').match(/清除筛选/g)).toHaveLength(1);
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
    expect(plain.match(/96 KiB/g)).toHaveLength(1);
    expect(plain).toContain('拖入规格文件即可切换为「直接使用规格」');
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
