import { AgentMood } from '../src/components/agents/AgentMood';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AgentMood } from '../src/components/agents/AgentMood';
import { InboxContext } from '../src/components/home/WorkbenchInbox';
import { WorkspaceCompanion } from '../src/components/layout/WorkspaceCompanion';
import { collaborationSummary, failureNotices, trackArrivals, failureReader } from '../src/components/layout/LopPet';
import { seedRuns } from '../src/data/seed';
import { RunListContext } from '../src/lib/run-list-source';

it('keeps the Lop smile accent exclusive to completion without replay on first view', () => {
  const done = renderToStaticMarkup(<AgentMood state="completed" companion />);
  expect(done).toContain('lop-smile');
  expect(done).not.toContain('data-arrival');
  expect(renderToStaticMarkup(<AgentMood state="completed" />)).not.toContain('lop-smile');
  for (const state of ['idle','running','waiting','failed','pending','interrupted'] as const) {
    const markup = renderToStaticMarkup(<AgentMood state={state} companion />);
    expect(markup).not.toContain('lop-smile');
    expect(markup).not.toContain('data-arrival');
  }
});

it('reserves the two decorative paws for the dock, not tiny agent badges or sleeping Lop', () => {
  for (const state of ['idle','running','waiting','failed','completed','interrupted','pending'] as const) {
    expect(renderToStaticMarkup(<AgentMood state={state} />)).not.toContain('lop-paws');
    const face = renderToStaticMarkup(<AgentMood state={state} companion />);
    expect(face).toContain('aria-hidden="true"');
    expect(face.match(/<ellipse /g) ?? []).toHaveLength(['pending','interrupted'].includes(state) ? 0 : 2);
  }
});

const run = { ...seedRuns[0]!, id: 'r/1', status: 'failed' as const };
const call = { id: 'abc', runId: run.id, nodeId: 'n&1', agentId: 'opencode', finishedAt: '2026-01-01T00:00:00Z' };

function render(source: 'live' | 'demo' | 'checking' | 'offline', ready = true, current?: NonNullable<Parameters<typeof WorkspaceCompanion>[0]['current']>) {
  return renderToStaticMarkup(<StaticRouter location="/">
    <RunListContext.Provider value={{ runs:[run], source, reload:async()=>{}, path:p=>p }}>
      <InboxContext.Provider value={{open:()=>true, data:{entries:[{kind:'meeting',at:'',evidence:'',title:'讨论',id:'x',href:'/meetings/x'}],
        message:null,ready,loading:false,unavailable:false,refresh:()=>{} }}}>
        <WorkspaceCompanion current={current} />
      </InboxContext.Provider>
    </RunListContext.Provider>
  </StaticRouter>);
}

describe('Lop 工作提醒', () => {
  it('keeps a single fixed session dock without a move control', () => {
    const html = render('live');
    expect(html).toContain('data-lop-dock="rail-session"');
    expect(html).not.toContain('data-lop-corner');
    expect(html).not.toContain('换个角落');
  });
  it('reflects the current run, including stopped states, without animating stale history as running', () => {
    const base = { monitor: false, onOpen: () => {} };
    for (const [status, pose] of [['running', 'running'], ['paused', 'interrupted'],
      ['draft', 'pending'], ['waiting_for_boss', 'waiting'], ['completed','completed'], ['failed', 'failed']] as const) {
      expect(render('live', true, { ...base, run: { ...run, status } })).toContain('data-lop-state="' + pose + '"');
    }
    expect(render('offline', false, { ...base, run: { ...run, status: 'running' } })).not.toContain('data-lop-state="running"');
  });
  it('counts actual parallel nodes and a separate approval, not distinct clients or queued work', () => {
    const node = { id: '1', title: '现场端', agent: '同一客户端', status: 'running' as const,
      description: '', type: 'implement' as const, dependsOn: [], files: [], attempts: 1 };
    const current = { ...run, status: 'running' as const, nodes: [node, { ...node, id: '2', title: '离线队列' },
      { ...node, id: '3', title: '待命', status: 'ready' as const },
      { ...node, id: '4', title: '批准', status: 'waiting_approval' as const, type: 'approval' as const }] };
    expect(collaborationSummary(current)).toEqual({ heading: '2 个任务并行中 · 1 项待审批', detail: '现场端、离线队列' });
    expect(collaborationSummary({ ...current, status: 'paused' }).heading).toBe('本次已暂停');
    expect(collaborationSummary({ ...current, recoveryIssue: { kind: 'inconsistent-completion', eventNumber: 1 } }).heading).toBe('恢复待核验');
    expect(collaborationSummary({ ...current, nodes: [] })).toEqual({ heading: '本次运行中', detail: current.title });
  });
  it('never surfaces a stale local count or invented failure', () => {
    for (const mode of ['demo','checking','offline'] as const) {
      expect(render(mode)).toContain('data-lop-trigger');
      expect(render(mode)).not.toContain('项待处理');
      expect(render(mode)).not.toContain('data-guide-jump="inbox"');
    }
    expect(render('live',false)).not.toContain('项待处理');
    expect(render('live')).toContain('1 项待处理');
    expect(render('live')).not.toContain('调用失败');
  });
  it('does not announce existing items on first read or repeated updates', () => {
    expect(trackArrivals(undefined,['a']).added).toBeUndefined();
    expect(trackArrivals(new Set(['a','b']),['b','a']).added).toBeUndefined();
    expect(trackArrivals(new Set(['a']),['a','b']).added).toBe('b');
    const empty = trackArrivals(new Set(['a']),[]);
    expect(trackArrivals(empty.seen, ['a']).added).toBeUndefined();
    expect(trackArrivals(new Set(Array.from({length:300},(_,i)=>String(i))),[]).seen.size).toBe(128);
  });
  it('opens only the precise failed node and projects no raw text', () => {
    const extra = {...call, error:'DO_NOT_DISPLAY'};
    const result=failureNotices([run],[extra]);
    expect(result[0]?.href).toBe('/runs/r%2F1?view=events&focus=failure&failedNode=n%261');
    expect(result[0]?.label).toBe('OpenCode 调用失败');
    expect(failureNotices([run],[{...call,agentId:'codebuddy'}])[0]?.label).toBe('CodeBuddy CLI 调用失败');
    expect(JSON.stringify(result)).not.toContain('DO_NOT_DISPLAY');
  });
  it('preserves one slow read and queues one follow-up, then ignores late replies on teardown', async () => {
    vi.useFakeTimers();
    const publish = vi.fn();
    const requests: AbortSignal[] = [];
    const reader = failureReader(publish, async signal => {
      requests.push(signal);
      await new Promise(resolve => setTimeout(resolve, 3000));
      return {failures:[call]};
    });
    try {
      reader.refresh();
      await vi.advanceTimersByTimeAsync(1);
      for (let i=0; i<20; i++) reader.refresh();
      await vi.advanceTimersByTimeAsync(3001);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(requests).toHaveLength(2);
      expect(requests[0]?.aborted).toBe(false);
      reader.stop();
      expect(requests[1]?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(4000);
      expect(publish).toHaveBeenCalledTimes(1);
    } finally { reader.stop(); vi.useRealTimers(); }
  });
  it('drops deleted, recovered and completion-conflict runs', () => {
    expect(failureNotices([], [call])).toEqual([]);
    expect(failureNotices([{...run,status:'completed'}], [call])).toEqual([]);
    expect(failureNotices([{...run,recoveryIssue:{kind:'inconsistent-completion',eventNumber:3}}], [call])).toEqual([]);
    expect(failureNotices([run],[{...call,finishedAt:'bad'}])).toEqual([]);
  });
});

it('keeps the same round companion outline through every expression', () => {
  const poses = (['idle','running','waiting','pending','interrupted','failed','completed'] as const)
    .map(state => renderToStaticMarkup(<AgentMood state={state} companion />));
  expect(poses.every(markup => markup.includes('viewBox="0 -2 28 28"'))).toBe(true);
  const paths = poses.map(markup => markup.match(/data-lop-outline="true" d="([^"]+)"/)?.[1]);
  expect(paths[0]).toBeTruthy();
  expect(new Set(paths).size).toBe(1);
  expect(poses[4]).toContain('<circle cx="10" cy="12.2"');
});


it('renders one face on the real sidebar entry without the outlined circles that read as a second mouth', () => {
  const base = { monitor: true, onOpen: () => {} };
  const silhouette = (svg: string) => svg.match(/data-lop-outline="true" d="([^"]+)"/)?.[1];
  const original = silhouette(renderToStaticMarkup(<AgentMood state="idle" companion />));
  expect(original).toBeTruthy();
  for (const status of ['running','waiting_for_boss','completed','failed','paused','draft'] as const) {
    const html = render('live', true, { ...base, run: { ...run, status } });
    const face = html.match(/<svg[^>]*data-lop-face="dock"[^>]*>.*?<\/svg>/)?.[0] ?? '';
    expect(silhouette(face), status).toBe(original);
    expect(face).toContain('aria-hidden="true"');
    expect(face).not.toMatch(/lop-paws|lop-cheeks|<ellipse/);
    expect(face.match(/class="lop-mouth(?: lop-smile)?"/g)).toHaveLength(1);
    expect(face.match(/class="agent-mood-eyes"/g)).toHaveLength(1);
    if (status !== 'waiting_for_boss') expect(face).toMatch(/class="lop-mouth(?: lop-smile)?"[^>]*fill="none"/);
  }
});
