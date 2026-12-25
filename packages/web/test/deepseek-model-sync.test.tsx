import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentCard } from '../src/components/agents/AgentCard';
import { seedAgents } from '../src/data/agents';
import { checkAgent, fetchAgentModels } from '../src/lib/api';

afterEach(() => vi.unstubAllGlobals());

const dsh = seedAgents.find(agent => agent.id === 'dsh-acp')!;
it.each(['installed', 'ready', 'missing'] as const)('never renders a catalog action in the %s DeepSeek row', availability => {
  for (const enabled of [true, false]) {
    for (const live of [true, false]) {
      const profile = { ...dsh, enabled, availability };
      const html = renderToStaticMarkup(<AgentCard profile={profile} onToggle={() => {}} onCheck={live ? vi.fn() : undefined}/>);
      expect(html).not.toMatch(/同步目录|同步本机模型|directory-sync/);
      expect(html.includes('aria-label="测试调用 ·')).toBe(live && availability !== 'missing');
    }
  }
});

it('retrieves the project-scoped exact model and effort via GET separately from the explicit inference test', async () => {
  const exactId = JSON.stringify(['deepseek-official', 'deepseek-v4-flash']);
  const levels = ['off', 'low', 'high', 'max'].map(id => ({ id, label: id }));
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
    models: [{ id: exactId, name: 'DeepSeek Flash', reasoning: { levels } }], selectedModel: exactId,
  }));
  vi.stubGlobal('fetch', fetch);
  const root = 'D:/fixture/project A';
  const result = await fetchAgentModels('dsh-acp', false, root, exactId);
  expect(result.selectedModel).toBe(exactId);
  expect(result.models[0]?.reasoning?.levels).toEqual(levels);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0]!;
  const request = new URL(url, 'http://localhost');
  expect(request.pathname).toBe('/api/agents/dsh-acp/models');
  expect(request.searchParams.get('workspaceRoot')).toBe(root);
  expect(request.searchParams.get('model')).toBe(exactId);
  expect(init.method).toBe('GET');
  expect(init.body).toBeUndefined();
  await checkAgent('dsh-acp');
  const [testUrl, testInit] = fetch.mock.calls[1]!;
  expect([testUrl, testInit.method]).toEqual(['/api/agents/dsh-acp/check?scope=local', 'POST']);
});
