import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HomePage } from '../src/pages/HomePage';
import { NewRunPage } from '../src/pages/NewRunPage';
import { RunRecordsPage } from '../src/pages/RunRecordsPage';
import { RecentRunItem } from '../src/components/home/RecentRunItem';
import { RunRecordRow } from '../src/components/runs/RunRecordRow';
import { seedRuns } from '../src/data/seed';
import { seedAgents } from '../src/data/agents';
import { fetchAgents, fetchRuntime } from '../src/lib/api';

const fixture = vi.hoisted(() => ({ empty: false, offline: false, preferredPm: '' }));
vi.mock('../src/lib/new-run-agent-store', () => ({
  useNewRunAgentStore: () => ({
    values: fixture.preferredPm ? {
      plan: { agentId: fixture.preferredPm, models: { [fixture.preferredPm]: 'planner-model' } },
      implement: { agentId: 'claude', models: { claude: 'old-implementation' } },
      review: { agentId: 'claude', models: { claude: 'old-review' } },
    } : {},
    load() {}, choose() {}, error: '',
  }),
}));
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
    const defaultPm = seedAgents.find(agent => agent.id === 'claude')!;
    const selected = seedAgents.find(agent => agent.id === fixture.preferredPm);
    const provider = fixture.preferredPm === 'api-fixture' ? { ...defaultPm, id: 'api-fixture', label: '文本模型 API', transport: 'http-model' as const } : undefined;
    const additional = provider ?? selected;
    const available = additional && additional.id !== defaultPm.id ? [defaultPm, { ...additional, enabled: true, availability: 'ready' as const }] : [defaultPm];
    const data = !fixture.offline && _loader === fetchAgents ? available
      : !fixture.offline && _loader === fetchRuntime ? { runner: 'real', workspace: 'git' } : fallback;
    return { data, source: 'live', loading: false, reload() {} };
  },
}));

describe('entry surfaces', () => {
  beforeEach(() => { fixture.empty = false; fixture.offline = false; fixture.preferredPm = ''; });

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
    for(const id of ['templates','models','grants','settings','cases'])expect(plain.match(new RegExp('<details[^>]*data-new-run-'+id+'[^>]*>'))?.[0]).not.toContain('open=""');
    expect(markup('/new?template=missing')).toMatch(/<details[^>]*data-new-run-templates[^>]*open=""/);
    expect(plain.match(/96 KiB/g)).toHaveLength(1);
    expect(plain).toContain('拖入或选取 .md / .txt');
    expect(plain).toContain('拆解前必选');
    expect(plain).not.toMatch(/输入建议|从规格到交付的流程/);
    expect(plain).toContain('开始规格访谈');
    expect(plain).toMatch(/<details[^>]*data-new-run-templates[^>]*>.*?<select(?![^>]*disabled)/);
    expect(plain).toContain('均衡拆解');
    expect(plain).toMatch(/最多 .*2.* 个并行/);
    expect(plain).toContain('审查轮次建议');
    expect(plain).toContain('不是强制上限');
  });

  it.each(['/new', '/new?meeting=planned', '/new?spec=interview', '/new?template=missing'])(
    'offers a single PM configuration and no legacy role form at %s', url => {
      const page = renderToStaticMarkup(<StaticRouter location={url}><NewRunPage /></StaticRouter>);
      expect(page).toContain('PM 选模');
      expect(page).not.toMatch(/固定分配|模型分配方式|调整角色与模型|不经人工确认|启用运行监督|普通 PM 规划|若要启用运行监督/);
      expect(page).toContain('全程监督');
      expect(page).toContain('最终交付由你确认');
      expect(page.match(/data-run-assignment=/g)).toHaveLength(1);
      expect(page).toContain('data-run-assignment="编排器"');
      expect(page.match(/data-model-grant-editor=/g)).toHaveLength(1);
      expect(page).toContain('派发前确认');
      expect(page.includes('沿用模板任务图，不重新拆解')).toBe(url.includes('template='));
    },
  );

  it.each([...seedAgents.map(agent => ({ id: agent.id, label: agent.label })), { id: 'api-fixture', label: '文本模型 API' }])(
    'keeps mandatory supervision and one PM selection for $id', ({ id, label }) => {
      fixture.preferredPm = id;
      const page = renderToStaticMarkup(<StaticRouter location="/new"><NewRunPage /></StaticRouter>);
      expect(page).toContain(label);
      expect(page).toContain('全程监督');
      expect(page).toContain('最终交付由你确认');
      expect(page).not.toMatch(/启用运行监督|关闭后按原流程|当前接入将使用普通 PM 规划/);
      expect(page.match(/data-run-assignment=/g)).toHaveLength(1);
    },
  );

  it('offers a retry rather than a misleading empty model picker while disconnected', () => {
    fixture.offline = true;
    const page = renderToStaticMarkup(<StaticRouter location="/new"><NewRunPage /></StaticRouter>);
    expect(page).toContain('未连接本地服务。');
    expect(page).toContain('重新读取');
    expect(page).not.toContain('data-model-grant-editor');
  });

  it('keeps the configured PM but never silently converts older role preferences to grants', () => {
    fixture.preferredPm = 'claude';
    const page = renderToStaticMarkup(<StaticRouter location="/new"><NewRunPage /></StaticRouter>);
    expect(page).toContain('planner-model');
    expect(page).not.toMatch(/old-implementation|old-review|data-grant-slot=/);
  });

  it('does not substitute a different client if the saved PM disappeared', () => {
    fixture.preferredPm = 'missing-pm';
    const page = renderToStaticMarkup(<StaticRouter location="/new"><NewRunPage /></StaticRouter>);
    expect(page).toContain('上次使用的编排器不可用');
    expect(page).toContain('请重新选择编排器');
    expect(page).not.toContain('planner-model');
  });

  it('shows a real prerequisite and does not claim an unavailable template is ready', () => {
    const intake = renderToStaticMarkup(<StaticRouter location="/new?template=missing"><NewRunPage /></StaticRouter>);
    expect(intake).toContain('启动前核对');
    expect(intake).toContain('请选择可用的工作流模板。');
    expect(intake).toMatch(/data-new-run-destination="" aria-invalid="false"/);
    expect(intake).not.toContain('配置已就绪，可以创建本次运行。');
  });
});
