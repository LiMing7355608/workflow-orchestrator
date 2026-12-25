import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { sendOrchestratorMessage } from '../src/lib/api';

afterEach(() => vi.unstubAllGlobals());

const messages = ['继续跑', '把这个失败节点再跑', '清掉误写文件后继续', '先看看状态'];

it.each(messages)('sends natural-language control text to the PM messages route: %s', async (text) => {
  const fetchMock = vi.fn(async () => Response.json({
    ok: true,
    reply: 'queued',
    applied: [],
    rejected: [],
  }));
  vi.stubGlobal('fetch', fetchMock);

  await sendOrchestratorMessage('run-1', { text });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(String(url)).toContain('/api/runs/run-1/messages');
  expect(init?.method).toBe('POST');
  expect(JSON.parse(String(init?.body))).toMatchObject({ text });
});

it('does not classify natural-language input in the browser before POSTing to the PM', () => {
  const source = readFileSync(new URL('../src/components/run/OrchestratorPanel.tsx', import.meta.url), 'utf8');
  expect(source).toContain('sendOrchestratorMessage(run.id');
  expect(source).not.toContain('isFailedNodeRetryRequest');
  expect(source).not.toContain('extractCleanupPaths');
  expect(source).not.toMatch(/if\s*\(failedTask\s*&&/);
});

