import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AgentMood } from '../src/components/agents/AgentMood';
import { InboxContext } from '../src/components/home/WorkbenchInbox';
import { WorkspaceCompanion } from '../src/components/layout/WorkspaceCompanion';
import { seedRuns } from '../src/data/seed';
import { RunListContext } from '../src/lib/run-list-source';

const running = { ...seedRuns[0]!, id: 'a/b', status: 'running' as const };
function render(source: 'live' | 'demo' | 'checking' | 'offline', runs = [running]) {
  return renderToStaticMarkup(<StaticRouter location="/">
    <RunListContext.Provider value={{ runs, source, reload: async () => {}, path: p => source === 'demo' ? p + (p.includes('?') ? '&' : '?') + 'demo=1' : p }}>
      <InboxContext.Provider value={{ open: () => true, data: {
        entries: [{ kind: 'meeting', at: '', evidence: '', title: '讨论', id: 'x', href: '/meetings/x' }],
        message: null, ready: true, loading: false, unavailable: false, refresh: () => {},
      } }}>
        <WorkspaceCompanion />
      </InboxContext.Provider>
    </RunListContext.Provider>
  </StaticRouter>);
}

describe('workspace companion', () => {
  it('opens one monitor directly or the running list when there are several', () => {
    expect(render('live')).toContain('href="/runs/a%2Fb?view=monitor"');
    expect(render('live', [running, { ...running, id: 'next' }])).toContain('href="/runs?status=running"');
    expect(render('live', [])).toContain('data-lop-trigger');
  });
  it('never presents demo, stale snapshots or recovery holds as running', () => {
    for (const source of ['offline', 'checking', 'demo'] as const) {
      expect(render(source)).not.toContain('data-mood="running"');
      expect(render(source)).toContain('data-lop-trigger');
      expect(render(source)).not.toContain('data-guide-jump="active"');
    }
    expect(render('offline')).toContain('本地服务未连接，点击重新检测');
    expect(render('offline')).toContain('data-guide-jump="recheck"');
    expect(render('demo')).toContain('href="/runs?demo=1"');
    expect(render('live', [{ ...running, recoveryIssue: { kind: 'inconsistent-completion', eventNumber: 3 } }])).not.toContain('data-mood="running"');
  });
  it('explains real provider controls and keeps navigation internal except the Google migration reference', () => {
    const markup = render('live');
    expect(markup).not.toContain('data-dot-trigger');
    expect(markup.match(/data-lop-trigger/g)).toHaveLength(1);
    expect(markup).toContain('data-dot-guide');
    expect(markup).toContain('data-guide-jump="inbox"');
    for (const text of ['添加接口', '服务地址（Base URL）', '读取模型', '模型 ID', '测试连接', '可能计费', '保存接口']) {
      expect(markup).toContain(text);
    }
    for (const path of ['/settings', '/agents?view=clients', '/new', '/meetings', '/runs']) expect(markup).toContain('href="' + path + '"');
    const links = markup.match(/href="https?:[^"]+"/g);
    expect(links).toEqual(['href="https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/"']);
  });
  it('keeps Google client selection optional, with no login or configuration side effects', () => {
    const markup = renderToStaticMarkup(<StaticRouter location="/agents"><WorkspaceCompanion /></StaticRouter>);
    expect(markup).toContain('data-guide-jump="cli" href="/agents?view=clients"');
    expect(markup).toMatch(/复制定位码.*Ctrl\+K/);
    const choice = markup.match(/<details data-guide-google-cli[^>]*>[\s\S]*?<\/details>/g);
    expect(choice).toHaveLength(1);
    const panel = choice![0]!;
    expect(panel).not.toMatch(/<details[^>]* open|<button|<form/);
    expect(panel).toContain('<summary>Gemini CLI 与 Antigravity CLI 怎么选？</summary>');
    expect(panel).toMatch(/<code>agy<\/code>.*Antigravity CLI.*个人免费版.*<code>gemini<\/code>.*Gemini CLI.*Enterprise/);
    expect(panel).toContain('检测到命令不代表已登录');
    expect(panel).toContain('target="_blank" rel="noopener noreferrer"');
  });
  it('shows the API article immediately and keeps six labelled pages reachable', () => {
    const markup = render('live', []);
    expect(markup).toContain('Lop 操作手册');
    expect(markup.match(/<details[^>]*>/g)).toEqual(['<details data-guide-google-cli="" class="lop-cli-choice">']);
    expect(markup).toMatch(/data-guide-topic="api"[^>]*aria-selected="true"/);
    expect(markup.match(/role="tab"/g)).toHaveLength(6);
    expect(markup.match(/role="tabpanel"[^>]*hidden/g)).toHaveLength(5);
    expect(markup).toContain('data-guide-select');
    expect(markup).toContain('核对失败节点');
  });
  it('distinguishes meeting trial, example replay, and actual application checks', () => {
    const markup = render('live');
    for (const label of ['用当前规格试运行', '向编排器汇报想法', '示例回放', '不读取、不启动本机应用', '不代表交互已经实测']) {
      expect(markup).toContain(label);
    }
    expect(markup).toContain('data-guide-jump="preview" href="/preview"');
    expect(render('demo')).toContain('data-guide-jump="preview" href="/preview?demo=1"');
    expect(render('demo')).toContain('data-guide-jump="cli" href="/agents?view=clients&amp;demo=1"');
  });
  it('opens the verification article for a failed run without dispatching a retry', () => {
    const output = renderToStaticMarkup(<StaticRouter location="/runs/a">
      <WorkspaceCompanion current={{ onOpen: () => {}, run: { ...running, status: 'failed' }, monitor: false }} />
    </StaticRouter>);
    expect(output).toMatch(/data-guide-topic="verify"[^>]*aria-selected="true"/);
    expect(output).not.toContain('retry-failed');
    expect(output).toContain('data-guide-jump="verify" href="/runs"');
  });
  it.each([
    ['/agents?view=clients', 'cli'], ['/settings?demo=1', 'api'], ['/new', 'new'], ['/meetings/abc', 'meeting'], ['/preview?runId=fixture', 'preview'],
  ])('starts on the relevant article at %s and returns without navigating away', (path, topic) => {
    const output = renderToStaticMarkup(<StaticRouter location={path}><WorkspaceCompanion /></StaticRouter>);
    expect(output).toMatch(new RegExp('data-guide-topic="' + topic + '"[^>]*aria-selected="true"'));
    expect(output).toContain('data-guide-return="' + topic + '"');
    expect(output).not.toContain('data-guide-jump="' + topic + '"');
    expect(output).toContain('返回当前页');
  });
  it('explains recovery holds without calling them failures or claiming a healthy run failed', () => {
    const held = { ...running, recoveryIssue: { kind: 'inconsistent-completion' as const, eventNumber: 3 } };
    const guide = (run: typeof held | typeof running) => renderToStaticMarkup(<StaticRouter location="/runs/a">
      <WorkspaceCompanion current={{ run, monitor: false, onOpen: () => {} }} />
    </StaticRouter>);
    expect(guide(held)).toMatch(/data-guide-topic="verify"[^>]*aria-selected="true"/);
    expect(guide(running)).not.toContain('data-contextual=');
  });
  it('distinguishes the listening face from an offline resting face', () => {
    const alert = render('live', []).match(/<svg[^>]*data-mood="waiting".*?<\/svg>/)?.[0];
    expect(alert).toContain('cx="10" cy="11.55"');
    expect(alert).toContain('cx="18" cy="11.15"');
    expect(alert).toMatch(/<circle class="lop-mouth" cx="14"/);
    const offline = render('offline').match(/<svg[^>]*data-mood="offline".*?<\/svg>/)?.[0];
    expect(offline).toContain('class="lop-mouth"');
    expect(offline).not.toMatch(/<circle class="lop-mouth"/);
  });
  it('keeps every Lop face browless while retaining its eyes and mouth', () => {
    for (const state of ['idle', 'queued', 'running', 'parallel', 'reviewing', 'checking', 'waiting', 'pending', 'completed', 'retrying', 'interrupted', 'offline', 'failed', 'skipped'] as const) {
      const face = renderToStaticMarkup(<AgentMood state={state} companion />);
      const eyes = face.match(/<g class="agent-mood-eyes">.*?<\/g>(?:<\/g>)?/);
      expect(eyes, state).not.toBeNull();
      // Outside the eye group, allow the outline, the mouth, and an explicit accent below eye level.
      const cheeks = face.match(/<g class="lop-cheeks".*?<\/g>/)?.[0] ?? '';
      if (cheeks) {
        expect(state).toBe('completed');
        expect(cheeks).toContain('14.4');
      }
      // The new sculpted silhouette has one fixed lateral ear crease and one below-face coat shadow.
      // Pin their actual geometry before excluding them, so adding a brow (even under these class
      // names) still fails, and retain the exact remaining outline/mouth-only invariant.
      const fold = face.match(/<path class="lop-ear-fold" d="([^"]+)"(?:\/>|><\/path>)/);
      const shadow = face.match(/<path class="lop-undercoat" d="([^"]+)"(?:\/>|><\/path>)/);
      expect(fold?.[1], state).toBe('M5.65 8.45C5.97 10.56 5.13 12.2 4.88 13.68M22.37 7.19C22.42 8.8 23.62 10.23 23.52 11.88');
      expect(shadow?.[1], state).toBe('M7.4 17.78C10.45 20.23 16.57 21.27 20.82 17.98C19.44 20.01 17.46 20.88 14.04 20.88C11.08 20.88 8.58 19.77 7.4 17.78Z');
      expect(face.replace(eyes![0], '').replace(cheeks, '').replace(fold![0], '').replace(shadow![0], '').match(/<(?:path|circle)\b/g), state).toHaveLength(2);
      if (state === 'running' || state === 'failed') {
        expect(eyes![0]).toContain('class="lop-gaze"');
        expect(eyes![0].match(/<circle /g)).toHaveLength(2);
      }
    }
  });

  it('links the current run to monitoring and events without issuing a command', () => {
    const face = (monitor: boolean) => renderToStaticMarkup(<StaticRouter location="/runs/a"><WorkspaceCompanion current={{ onOpen: () => {}, run: running, monitor }} /></StaticRouter>);
    expect(face(false)).toContain('data-guide-jump="monitor"');
    expect(face(true)).toContain('data-guide-jump="events"');
    expect(face(true)).toContain('data-mood="running"');
  });
});
