import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { controlRuntime, previewUrl, readRuntime, repairDraft, type AppRuntime } from '../src/lib/app-runtime';
import { RunListContext } from '../src/lib/run-list-source';
import { AppPreviewPage } from '../src/pages/AppPreviewPage';
import { RuntimePanel } from '../src/pages/RuntimePanel';
import { quickMatches } from '../src/components/layout/WorkspaceShortcuts';
import { RunHeader } from '../src/components/run/RunHeader';
import { getRunDetail } from '../src/data/run-detail';
import { startRunIteration } from '../src/lib/api';

const snapshot = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/use-live-snapshot', () => ({ useLiveSnapshot: snapshot }));

const id = 'release-12', sessionId = '955363e1-aab8-4735-84cc-d35a78f4d117';
const run = { ...getRunDetail('run-collab-core')!, id, title: '巡点 App', status: 'completed' as const };
const plan: AppRuntime = {
  runId: id, revision: '545363e1-aab8-4735-84cc-d35a78f4d121', commit: 'e'.repeat(40),
  kind: 'fullstack', requirements: ['Node.js', 'Python'], commands: ['npm ci --ignore-scripts', 'uvicorn'],
  blockers: [], state: 'idle', logs: [],
};
const app: AppRuntime = { ...plan, sessionId, state: 'running', url: 'http://127.0.0.1:54321/' };
const failed: AppRuntime = { ...app, state: 'failed', error: '安装依赖失败' };
function respond(value: unknown, status = 200) {
  const fn = vi.fn(async () => Response.json(value, { status }));
  vi.stubGlobal('fetch', fn);
  return fn;
}
function render(data: AppRuntime, canRepair = true) {
  snapshot.mockReturnValue({ data: { data }, loading: false, reload: vi.fn(), refresh: vi.fn() });
  return renderToStaticMarkup(<StaticRouter location="/preview">
    <RuntimePanel runId={id} title={run.title} canRepair={canRepair} />
  </StaticRouter>);
}
function page(location: string, source: 'live' | 'offline' | 'demo' = 'live') {
  return renderToStaticMarkup(<StaticRouter location={location}>
    <RunListContext.Provider value={{ runs: [run], source, reload: vi.fn(), path: p => p }}>
      <AppPreviewPage />
    </RunListContext.Provider>
  </StaticRouter>);
}
afterEach(() => { vi.unstubAllGlobals(); snapshot.mockReset(); });

describe('运行与预览', () => {
  it('offers one preview entry from a real completed run and command palette', () => {
    snapshot.mockReturnValue({ data: { total: 12345, rows: [{tokens:{input:321}}] } });
    const header = (live: boolean) => renderToStaticMarkup(<StaticRouter><RunHeader run={run} allowPreview={live} /></StaticRouter>);
    const liveHeader = header(true);
    expect(liveHeader).toContain('data-usage-state="unknown"');
    expect(liveHeader).toContain('data-usage-coverage="unknown"');
    expect(liveHeader).toContain('class="run-usage-amount">12,345</strong><span class="run-usage-unit">Token</span>');
    expect(liveHeader).toContain('累计已上报 Token 12,345');
    expect(liveHeader).toContain('最近有记录的输入 321');
    expect(liveHeader).not.toContain('usage-dial-fill');
    expect(header(true)).toContain('href="/preview?runId=release-12"');
    expect(header(false)).not.toContain('data-run-preview-entry');
    expect(quickMatches('预览', []).pages.map(item => item.to)).toEqual(['/preview']);
    expect(quickMatches('交付档案', []).pages).toEqual([]);
  });

  it('requires one explicit live record, never substitutes a run or inspects a demo', () => {
    expect(page('/preview')).toContain('先选择一条运行记录');
    expect(page('/preview?runId=missing')).toContain('未找到唯一');
    expect(page('/preview?runId=release-12&runId=release-12')).toContain('未找到唯一');
    expect(page('/preview?demo=0&demo=1&runId=release-12')).toContain('示例回放');
    expect(page('/preview?runId=release-12', 'offline')).toContain('暂停操作');
    expect(snapshot).not.toHaveBeenCalled();
    snapshot.mockReturnValue({ data: { data: plan } });
    const selected = page('/preview?runId=release-12');
    expect(selected).toContain('data-preview-run');
    expect(selected).toContain('data-preview-files');
    expect(selected).toContain('data-preview-action="start"');
    expect(selected).not.toContain('交付档案');
  });

  it('opens an eligible plan without running commands and keeps blockers honest', () => {
    const fetch = respond({});
    const idle = render(plan);
    expect(idle).toContain('有集成版本不代表');
    expect(idle).toContain('npm ci --ignore-scripts');
    expect(idle).not.toMatch(/iframe|confirm-preview|data-preview-action="(?:stop|restart|open)"/);
    expect(fetch).not.toHaveBeenCalled();
    const unavailable = render({ ...plan, kind: 'unsupported', blockers: ['缺少应用入口'] });
    expect(unavailable).toContain('缺少应用入口');
    expect(unavailable).not.toMatch(/iframe|data-preview-action="start"/);
  });

  it('mounts only a different canonical loopback origin, with no popup or top-navigation permissions', () => {
    expect(previewUrl(app, '54321')).toBeUndefined();
    for (const url of ['http://127.0.0.1:1000/', 'http://127.0.0.1:65536/', 'http://localhost:54321/',
      'http://0177.0.0.1:54321/', 'http://evil@127.0.0.1:54321/', 'http://127.0.0.1:54321/?key=bad',
      'https://127.0.0.1:54321/', 'javascript:alert(42)', 'http://example.com:54321/']) {
      expect(render({ ...app, url })).not.toMatch(/<iframe|data-preview-action="open"/);
    }
    const html = render({ ...app, logs: [{ at: '2026-12-12T00:00:00Z', source: 'stdout', text: '<img src=bad>' }] });
    expect(html).toContain('sandbox="allow-scripts allow-forms allow-same-origin"');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('data-preview-action="stop"');
    expect(html).toContain('data-preview-action="restart"');
    expect(html).toContain('&lt;img src=bad&gt;');
    expect(html).not.toMatch(/allow-popups|allow-top-navigation|<img/);
    expect(render({ ...app, state: 'stopped' })).not.toContain('<iframe');
    expect(render(failed)).toContain('生成 Agent 修复草稿');
    expect(render(failed, false)).toContain('暂不能创建修复迭代');
  });

  it('identifies the phase-tagged stderr used by real launches without treating progress as a failure', () => {
    const logs = ['构建前端 · stderr', '启动后端 · stderr', '安装依赖', 'stderr', 'error', 'stderr notice'].map(source =>
      ({ at: '2026-12-12T00:00:00Z', source, text: 'boot' }));
    const html = render({ ...app, logs });
    expect(html).toContain('标准错误流 · 4');
    expect(html.match(/data-stream="stderr"/g)).toHaveLength(4);
    expect(html).toContain('启动后端 · stderr');
    expect(html).toContain('data-preview-action="stop"');
    expect(html).not.toContain('生成 Agent 修复草稿');
  });

  it('shows only the last verified logs on a temporary disconnect, never a stale iframe or controls', () => {
    for (const last of [app, failed]) {
      const logs = [{ at: '2026-12-12T00:00:00Z', source: '工作台', text: '已记录的输出' }];
      snapshot.mockReturnValue({ data: { data: { ...last, logs } }, stale: true, lastSuccessAt: Date.now() });
      const html = page('/preview?runId=' + id);
      expect(html).toContain('操作已暂停');
      expect(html).toContain('重新检查');
      expect(html).toContain('已记录的输出');
      expect(html).not.toMatch(/<iframe|data-preview-action=|confirm-preview|confirm-repair|127\.0\.0\.1/);
    }
  });

  it('distinguishes real environment results, startup waiting and an interactive preview', async () => {
    const environment: NonNullable<AppRuntime['environment']> = {
      platform: 'win32',
      tools: [
        { id: 'node', status: 'ready', version: 'v24.1.2', detail: '已核对版本' },
        { id: 'python', status: 'missing', detail: '请安装受支持的 Python' },
      ],
    };
    const blockedPlan = { ...plan, environment };
    const blocked = render(blockedPlan);
    expect(blocked).toContain('本机环境探测');
    expect(blocked).toContain('Windows');
    expect(blocked).toContain('v24.1.2');
    expect(blocked).toContain('请安装受支持的 Python');
    expect(blocked).not.toMatch(/<iframe|data-preview-action="start"/);
    const start = respond(app);
    await expect(controlRuntime(blockedPlan, 'start')).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
    for (const invalid of [
      { ...environment, tools: [null] },
      { ...environment, tools: [environment.tools[0], environment.tools[0]] },
      { ...environment, tools: [{ ...environment.tools[0], status: 'maybe' }] },
    ]) {
      respond({ ...plan, environment: invalid });
      expect(await readRuntime(id)).toHaveProperty('message');
    }
    expect(render(plan)).toContain('未提供探测结果');
    const starting = render({ ...app, state: 'starting' });
    expect(starting).toContain('正在等待本机服务');
    expect(starting).not.toContain('<iframe');
    const ready = render({ ...app, environment: { ...environment, tools: [environment.tools[0]] } });
    expect(ready).toContain('本机探测通过');
    expect(ready).toContain('本机地址已通过核验');
    expect(ready).toContain('集成应用实时预览');
  });

  it('uses bounded read recovery only on transient HTTP failures, never retries commands', async () => {
    for (const status of [408, 429, 500, 503]) {
      const read = respond({ message: '繁忙' }, status);
      expect(await readRuntime(id)).toBeNull();
      expect(read).toHaveBeenCalledTimes(1);
    }
    for (const status of [403, 404, 409]) {
      respond({ message: '不可读取' }, status);
      expect(await readRuntime(id)).toEqual({ message: '不可读取' });
    }
    const start = respond({ message: '繁忙' }, 503);
    await expect(controlRuntime(plan, 'start')).rejects.toThrow('繁忙');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('validates read versions and sends only the reviewed pin and exact session on actions', async () => {
    const read = respond(plan);
    expect(await readRuntime(id)).toEqual({ data: plan });
    expect(read).toHaveBeenCalledWith('/api/runs/release-12/app-runtime', expect.objectContaining({ cache: 'no-store' }));
    for (const changed of [{ runId: 'other' }, { state: 'running', sessionId: '' }, { logs: [null] }, { kind: 'constructor' }, { commit: '..' }]) {
      respond({ ...plan, ...changed });
      expect(await readRuntime(id)).toHaveProperty('message');
    }
    const pin = { revision: plan.revision, commit: plan.commit, approved: true };
    for (const [action, expected] of [['start', pin], ['stop', { sessionId }], ['restart', { ...pin, sessionId }]] as const) {
      const fn = respond(app);
      await controlRuntime(action === 'start' ? plan : app, action);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith('/api/runs/release-12/app-runtime/' + action,
        expect.objectContaining({ method: 'POST', body: JSON.stringify(expected) }));
    }
    const blocked = respond(app);
    await expect(controlRuntime({ ...plan, blockers: ['X'] }, 'start')).rejects.toThrow();
    await expect(controlRuntime(plan, 'stop')).rejects.toThrow();
    expect(blocked).not.toHaveBeenCalled();
    respond({ ...app, commit: 'a'.repeat(40) });
    await expect(controlRuntime(plan, 'start')).rejects.toThrow('集成版本已变化');
  });

  it('accepts a server-owned failed-session draft, passes no raw logs and pins the new iteration', async () => {
    const goal = '修复集成应用，重新确认';
    const draft = { goal, runId: id, sessionId, commit: plan.commit };
    const fn = respond({ ...draft, logs: ['not for the planner'] });
    expect(await repairDraft(failed)).toEqual(draft);
    expect(fn).toHaveBeenCalledWith('/api/runs/release-12/app-runtime/repair-draft?sessionId=' + sessionId,
      expect.objectContaining({ cache: 'no-store' }));
    for (const change of [{ sessionId: 'old' }, { runId: 'another' }, { commit: 'a'.repeat(40) }, { goal: '' }]) {
      respond({ ...draft, ...change });
      await expect(repairDraft(failed)).rejects.toThrow();
    }
    const submit = respond({ id: 'new-run' });
    expect((await startRunIteration(id, goal, draft.commit)).id).toBe('new-run');
    expect(submit).toHaveBeenCalledWith('/api/runs', expect.objectContaining({ method: 'POST',
      body: JSON.stringify({ iterateFrom: id, title: goal, goal, expectedIterationCommit: draft.commit, supervisorEnabled: true }) }));
  });
});
