import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { MonitorAgents } from '../src/components/monitor/MonitorAgents';
import { buildAgents, monitorWaitKind } from '../src/components/monitor/monitor-data';
import { MonitorStatus } from '../src/components/monitor/MonitorStatus';
import { TaskChainSync, locateTask } from '../src/components/monitor/TaskChainSync';
import { MonitorCoordinator, latestRunningIndex } from '../src/components/monitor/MonitorCoordinator';
import type { MonitorTask } from '../src/components/monitor/monitor-data';
import type { WorkflowRunDetail } from '../src/types/workflow';
import type { AgentInterval } from '../src/types/operations';

const run = { title: '桌面应用设计', nodes: [] } as unknown as WorkflowRunDetail;
const noop = () => undefined;
const task = (index: number, state: MonitorTask['state'], dependencies: string[] = []): MonitorTask => ({
  id: 't' + index, title: '任务 ' + index, state, type: '实现', agentId: 'codex', agentLabel: 'Codex',
  dependencies, statusLabel: state === 'running' ? '运行中' : '待执行',
});

it('distinguishes queue waiting from dependency waiting without changing runtime state',()=>{
  expect(monitorWaitKind('waiting')).toBe('queue');
  expect(monitorWaitKind('waiting','等待模型名额')).toBe('queue');
  expect(monitorWaitKind('waiting','等待依赖')).toBe('dependency');
  expect(monitorWaitKind('running','等待依赖')).toBeUndefined();
  const html=renderToStaticMarkup(<><MonitorStatus state="waiting"/><MonitorStatus state="waiting" label="等待依赖"/></>);
  expect(html).toMatch(/data-state="waiting" data-wait-kind="queue".*?data-status-icon="waiting".*?等待中/);
  expect(html).toMatch(/data-state="waiting" data-wait-kind="dependency".*?data-status-icon="waiting-dependency".*?等待依赖/);
});
it('groups visible jobs on the rail with the timeline marker as the only incoming connector anchor', () => {
  const tasks = [task(1, 'completed'), task(2, 'pending'), task(3, 'running', ['t1']), task(4, 'pending'), task(5, 'pending'), task(6, 'pending'), task(7, 'pending')];
  const view = renderToStaticMarkup(<MonitorCoordinator run={run} tasks={tasks} calls={[]} coordinationCalls={[]}
    onTask={noop} onCall={noop} onDelivery={noop} />);
  expect(view).toContain('子任务顺序（依赖关系以任务标注为准）');
  expect(view.match(/class="monitor-task-rail-dot" data-flow-end="task:[^"]+" aria-hidden="true"/g)).toHaveLength(7);
  expect(view.match(/data-task-state="running"/g)).toHaveLength(1);
  expect(view.match(/data-flow-end=/g)).toHaveLength(7);
  expect(view).toContain('title="依赖 任务 1"');
  expect(view).not.toContain('依赖 任务 2');
  expect(view).not.toContain('data-flow-end-group=');
  expect(view).toContain('data-flow-end="task:t7"');
  expect(view).not.toContain('<i ');
  expect(view).toMatch(/<span class="monitor-status" data-state="running"><svg [^>]*data-status-icon="running".*?<\/svg>运行中<\/span>/);
  expect(view).toContain('任务 3 · 运行中');
});

it('keeps all 90 tasks reachable in DAG order without expanding and follows the newest running row only', () => {
  const tasks = Array.from({ length: 90 }, (_, i) => task(i + 1, 'pending'));
  const timed = (n: number, seconds: number): MonitorTask => ({
    ...task(n, 'running'), node: { startedAt: new Date(seconds * 1000).toISOString() } as MonitorTask['node'],
  });
  tasks[1] = timed(2, 1);
  tasks[82] = timed(83, 2);
  tasks[83] = timed(84, 2);
  tasks[88] = { ...timed(89, 3), state: 'waiting', statusLabel: '等待模型名额' };
  tasks[89] = { ...task(90, 'waiting'), statusLabel: '等待依赖' };
  expect(latestRunningIndex(tasks)).toBe(82);
  const html = renderToStaticMarkup(<MonitorCoordinator run={run} tasks={tasks} calls={[]} coordinationCalls={[]}
    onTask={noop} onCall={noop} onDelivery={noop} />);
  expect(html).toContain('data-following="true"');
  expect(html).not.toContain('显示更多任务');
  expect([...html.matchAll(/data-flow-row="task:([^"]+)"/g)].map(match => match[1])).toEqual(tasks.map(t => t.id));
  expect(html.match(/data-task-state="running"/g)).toHaveLength(3);
  expect(html.match(/data-task-state="waiting"/g)).toHaveLength(2);
  tasks[82] = task(83, 'completed');
  expect(latestRunningIndex(tasks)).toBe(83);
  expect(latestRunningIndex(tasks.slice(85))).toBe(-1);
});

it('shares one current ID across a long DAG and its per-Agent subsequences, ignoring stale active calls', () => {
  const tasks = Array.from({ length: 90 }, (_, i) => ({
    ...task(i + 1, i === 82 ? 'running' : 'pending'), agentId: i % 3 ? 'codex' : 'opencode',
  }));
  tasks[88] = { ...task(89, 'waiting'), agentId: 'queued', statusLabel: '等待模型名额' };
  const stale = { agentId: 'queued', nodeId: 't89', status: 'running', startedAt: '2026-12-10T00:00:00Z' } as AgentInterval;
  const agents = buildAgents(tasks, [stale]);
  expect(agents.find(agent => agent.id === 'queued')?.state).toBe('waiting');
  const html = renderToStaticMarkup(<TaskChainSync root={React.createRef<HTMLDivElement>()} tasks={tasks}>
    <MonitorAgents agents={agents} coordinationCalls={[]} now={0} onTask={noop} onCall={noop} onOpen={noop} />
    <MonitorCoordinator run={run} tasks={tasks} calls={[]} coordinationCalls={[]}
      onTask={noop} onCall={noop} onDelivery={noop} />
  </TaskChainSync>);
  expect(html.match(/data-agent-chain=/g)).toHaveLength(3);
  expect(html.match(/data-flow-row="task:t83"\s+aria-current="step"/g)).toHaveLength(2);
  expect(html.match(/aria-current="step"/g)).toHaveLength(2);
  expect(html.match(/等待模型名额/g)?.length).toBeGreaterThanOrEqual(2);
  expect(html).not.toContain('显示更多任务');
  expect([...html.matchAll(/data-flow-start="task:([^"]+)"/g)].map(m => m[1]))
    .toEqual(agents.flatMap(agent => agent.tasks.map(t => t.id)));
});

it('moves only matching inner viewports; manual focus skips its own column and respects reduced motion', () => {
  const viewport = () => ({ clientHeight: 100, clientTop: 0, scrollHeight: 900, scrollTop: 0,
    getBoundingClientRect: () => ({ top: 10 }), scrollTo: vi.fn() });
  const a = viewport(), b = viewport(), center = viewport();
  const row = (id: string, list: ReturnType<typeof viewport>) => ({
    dataset: { flowRow: id }, closest: (selector: string) => selector.startsWith('[data-agent-chain]') ? list : null, getBoundingClientRect: () => ({ top: 400, height: 20 }),
  });
  const root = { querySelectorAll: () => [row('task:t8', a), row('task:t4', b), row('task:t8', center)] };
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
  vi.stubGlobal('document', { hidden: false });
  try {
    locateTask(root as unknown as HTMLElement, 'task:t8');
    expect(a.scrollTo).toHaveBeenCalledWith({ top: 350, behavior: 'instant' });
    expect(center.scrollTo).toHaveBeenCalledTimes(1);
    locateTask(root as unknown as HTMLElement, 'task:t8', a as unknown as HTMLElement);
    expect(a.scrollTo).toHaveBeenCalledTimes(1);
    expect(center.scrollTo).toHaveBeenCalledTimes(2);
    expect(b.scrollTo).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it('leaves visible tasks stationary, smoothly locates both nearby and far-away tasks', () => {
  const list = { clientHeight:100,clientTop:0,scrollHeight:900,scrollTop:20,scrollTo:vi.fn(),getBoundingClientRect:()=>({top:10}) };
  let top=65;
  const row = { dataset:{flowRow:'task:t1'},closest:(selector: string)=>selector.startsWith('[data-agent-chain]') ? list : null,getBoundingClientRect:()=>({top,height:20}) };
  const root = { querySelectorAll:()=>[row] } as unknown as HTMLElement;
  vi.stubGlobal('window',{matchMedia:()=>({matches:false})});
  vi.stubGlobal('document', { hidden: false });
  try {
    locateTask(root,'task:t1');
    expect(list.scrollTo).not.toHaveBeenCalled();
    top=105;
    locateTask(root,'task:t1');
    expect(list.scrollTo).toHaveBeenLastCalledWith({top:75,behavior:'smooth'});
    locateTask(root,'task:t1',undefined,true);
    expect(list.scrollTo).toHaveBeenLastCalledWith({top:75,behavior:'instant'});
    top=890;
    locateTask(root,'task:t1');
    expect(list.scrollTo).toHaveBeenLastCalledWith({top:800,behavior:'smooth'});
  } finally { vi.unstubAllGlobals(); }
});

it('rails fallback call records without marking a returned call as running', () => {
  const call: AgentInterval = {
    id: 'check', runId: 'run', runTitle: '桌面应用设计', agentId: 'opencode', agentLabel: 'OpenCode',
    role: 'plan', title: '任务草案交叉核对', description: '', status: 'completed', startedAt: '2026-12-11T00:00:00Z',
  };
  const view = renderToStaticMarkup(<MonitorCoordinator run={run} tasks={[]} calls={[call]} coordinationCalls={[call]}
    onTask={noop} onCall={noop} onDelivery={noop} />);
  expect(view).toContain('编排调用记录');
  expect(view).toContain('data-flow-end="call:check"');
  expect(view).toContain('已返回');
  expect(view).not.toContain('data-task-state="running"');
});

it('projects the inner task before revealing its full model card; parallel lists never steer the fleet', () => {
  const box = (height: number, top: number) => ({
    clientHeight: height, clientTop: 0, scrollHeight: 2000, scrollTop: 0, scrollTo: vi.fn(),
    getBoundingClientRect: () => ({ top }),
  });
  const fleet = box(400, 480), page = box(600, 110), target = box(140, 1600), parallel = box(140, 850);
  const row = (id: string, jobs: typeof target) => ({
    dataset: { flowRow: id, agentCurrent: 'true' },
    closest: (selector: string) => selector.startsWith('[data-agent-chain]') ? jobs :
      selector === '[data-agent-fleet]' ? fleet : selector === '.monitor-agent-card' ?
      { getBoundingClientRect: () => ({ top: 1480, height: 260 }) } : null,
    getBoundingClientRect: () => ({ top: jobs.getBoundingClientRect().top + 350, height: 35 }),
  });
  const root = {
    querySelectorAll: () => [row('task:across', parallel), row('task:target', target)],
    querySelector: () => ({ getBoundingClientRect: () => ({ top: 440 }) }),
    closest: () => page,
  } as unknown as HTMLElement;
  vi.stubGlobal('window', { innerHeight: 710, matchMedia: () => ({ matches: false }) });
  vi.stubGlobal('document', { hidden: false });
  try {
    locateTask(root, 'task:target', undefined, false, true);
    expect(target.scrollTo).toHaveBeenCalledWith({ top: 297.5, behavior: 'smooth' });
    expect(parallel.scrollTo).toHaveBeenCalledTimes(1);
    expect(fleet.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 930, behavior: 'smooth' });
    expect(page.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 318, behavior: 'smooth' });
    locateTask(root, 'task:target');
    expect(page.scrollTo).toHaveBeenCalledTimes(1); // no page jumps on SSE
    page.clientHeight = 1000;
    vi.stubGlobal('window', { innerHeight: 1110, matchMedia: () => ({ matches: false }) });
    locateTask(root, 'task:target', undefined, false, true);
    expect(page.scrollTo).toHaveBeenCalledTimes(1); // already visible
  } finally { vi.unstubAllGlobals(); }
});
