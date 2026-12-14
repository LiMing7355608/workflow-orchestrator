import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MonitorTimeline } from '../src/components/monitor/MonitorTimeline';
import type { MonitorAgent } from '../src/components/monitor/monitor-data';

it('does not present a waiting dependency or an unfinished task as a live CLI call', () => {
  const waiting: MonitorAgent = {
    id: 'a', label: 'Agent A', brand: 'blue', state: 'running', calls: [],
    tasks: [{ id: 't', title: '复核', type: 'review', dependencies: ['previous'], state: 'waiting', statusLabel: '等待依赖', agentLabel: 'A' }],
  };
  const markup = renderToStaticMarkup(<MonitorTimeline agents={[waiting]} now={10000} onCall={() => undefined} />);
  expect(markup).toContain('暂无进行中的调用');
  expect(markup).toContain('1 个节点等待依赖');
  expect(markup).toContain('0 个调用已返回');
});

it('shows a queued meeting turn without counting it as a running model call or an approval', () => {
  const agent: MonitorAgent = {
    id: 'role:review', label: '审查员', brand: 'blue', state: 'waiting', tasks: [],
    calls: [{ id: 'waiting-review', runId: 'meeting-test', runTitle: '会议', role: 'meeting',
      agentId: 'a', agentLabel: 'A', title: '独立复核', description: '等待名额', status: 'running',
      startedAt: '2026-12-14T00:00:00.000Z',
      queue: { queuedAt: '2026-12-14T00:00:01.000Z', reason: 'model' } }],
  };
  const html = renderToStaticMarkup(<MonitorTimeline agents={[agent]} live now={Date.parse('2026-12-14T00:00:08.000Z')} onCall={() => undefined} />);
  expect(html).toContain('暂无进行中的调用');
  expect(html).toContain('1 个调用排队');
  expect(html).toContain('等待模型名额');
  expect(html).not.toContain('等待审批');
});
