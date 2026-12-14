import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { updateProviderDraft, ModelProviderPanel } from '../src/components/agents/ModelProviderPanel';
import { checkAgent, fetchAgents, fetchLocalClients, probeAgents, setAgentEnabled } from '../src/lib/api';

it('drops unsaved credentials on any endpoint or protocol change, not on unrelated edits', () => {
  const draft = Object.freeze({ label: '巡点', protocol: 'openai' as const, baseUrl: 'https://example.org/v1', apiKey: 'test-only' });
  expect(updateProviderDraft(draft, { model: 'new' })).toMatchObject({ model: 'new', apiKey: draft.apiKey });
  for (const patch of [{ baseUrl: 'https://other.example/v1' }, { baseUrl: 'https://example.org/v2' }, { protocol: 'anthropic' as const }]) {
    const moved = updateProviderDraft(draft, patch);
    expect(moved).not.toHaveProperty('apiKey');
    expect(updateProviderDraft(moved, { baseUrl: draft.baseUrl, protocol: draft.protocol })).not.toHaveProperty('apiKey');
    expect(updateProviderDraft(moved, { apiKey: 'next-test' }).apiKey).toBe('next-test');
  }
});

const view = vi.hoisted(() => ({ enabled: false as boolean | undefined }));
vi.mock('../src/lib/use-api', () => ({
  useApiResource: () => ({
    data: [{ id: 'provider-fixture', label: '兼容接口', protocol: 'openai', baseUrl: 'https://example.org/v1',
      model: 'test-model', enabled: view.enabled, hasKey: true }],
    source: 'live', loading: false, reload() {},
  }),
}));

afterEach(() => { vi.unstubAllGlobals(); view.enabled = false; });

it('keeps API profiles in assignment lists, not local management, even against a legacy service', async () => {
  const rows = [{ id: 'local', transport: 'cli' }, { id: 'sdk', transport: 'claude-sdk' },
    { id: 'other' }, { id: 'provider-fixture', transport: 'http-model' }];
  const request = vi.fn(async (_url: string) => Response.json(rows));
  vi.stubGlobal('fetch', request);
  expect(await fetchLocalClients()).toEqual(rows.slice(0, 3));
  expect(await fetchAgents()).toEqual(rows);
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/agents?scope=local', '/api/agents']);
});

it('scopes probes, tests and enable changes without submitting keys or settings', async () => {
  const request = vi.fn(async (_url: string, _init: RequestInit) => Response.json([]));
  vi.stubGlobal('fetch', request);
  await probeAgents();
  await checkAgent('client');
  await setAgentEnabled('client', true, 'local');
  await setAgentEnabled('provider-fixture', false, 'api');
  expect(request.mock.calls.map(([url, init]) => [url, init.method, init.body])).toEqual([
    ['/api/agents/probe?scope=local', 'POST', undefined],
    ['/api/agents/client/check?scope=local', 'POST', undefined],
    ['/api/agents/client/enabled?scope=local', 'POST', '{"enabled":true}'],
    ['/api/agents/provider-fixture/enabled?scope=api', 'POST', '{"enabled":false}'],
  ]);
});

it('shows the saved switch on the API row without claiming a model reply or guessing unknown status', () => {
  const render = () => renderToStaticMarkup(<ModelProviderPanel />);
  expect(render()).toMatch(/role="switch" aria-checked="false" aria-label="启用接口 兼容接口"/);
  view.enabled = true;
  expect(render()).toMatch(/role="switch" aria-checked="true" aria-label="停用接口 兼容接口"/);
  expect(render().replace(/<[^>]+>/g, '')).not.toContain('已验证');
  view.enabled = undefined;
  expect(render()).toContain('启用状态未知');
  expect(render()).not.toContain('role="switch"');
});
