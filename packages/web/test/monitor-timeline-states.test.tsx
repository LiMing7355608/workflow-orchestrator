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
