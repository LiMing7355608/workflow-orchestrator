import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_AGENT_PROFILES, type AgentRunner } from '@orchestrator/core';
import { buildApp } from '../src/app.js';

afterEach(() => vi.unstubAllEnvs());

it('uses the saved Agent switch in the live catalog across probes and restarts', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const data = await mkdtemp(join(tmpdir(), 'agent-settings-'));
  const options = { logger: false as const, logPath: join(data, 'events.jsonl') };
  let ctx = await buildApp(options);
  try {
    const enabled = (body: string) => JSON.parse(body).find((agent: { id: string }) => agent.id === 'workbuddy')?.enabled;
    const settings = '/api/agents/workbuddy/enabled';
    expect(enabled((await ctx.app.inject('/api/agents')).body)).toBe(true);
    const toggled = await ctx.app.inject({ url: settings, method: 'POST', payload: { enabled: false } });
    expect(toggled.statusCode).toBe(200);
    expect(enabled(toggled.body)).toBe(false);
    const reprobe = await ctx.app.inject({ url: '/api/agents/probe', method: 'POST' });
    expect(enabled(reprobe.body)).toBe(false);
    await ctx.app.close();
    ctx = await buildApp(options);
    expect(enabled((await ctx.app.inject('/api/agents')).body)).toBe(false);
  } finally {
    await ctx.app.close();
    await rm(data, { recursive: true, force: true });
  }
});

it('requires a model reply and invalidates an earlier check when the CLI version differs', async () => {
  vi.stubEnv('AGENT_RUNNER', 'real');
  const data = await mkdtemp(join(tmpdir(), 'agent-verification-'));
  const agent = DEFAULT_AGENT_PROFILES.find((profile) => profile.id === 'workbuddy')!;
  const catalog = [{ ...agent, launch: { ...agent.launch, bin: 'node', parser: 'plain' as const } }];
  const runner: AgentRunner = {
    async run(_request, onChunk) {
      onChunk('WORKFLOW_OK');
      return { ok: true, exitCode: 0, output: 'WORKFLOW_OK' };
    },
  };
  const options = { logger: false as const, logPath: join(data, 'events.jsonl'), catalog, runner };
  let ctx = await buildApp(options);
  try {
    const profile = async () => (await ctx.app.inject('/api/agents')).json()[0];
    expect((await profile()).availability).toBe('installed');
    const check = await ctx.app.inject({ url: '/api/agents/workbuddy/check', method: 'POST' });
    expect(check.statusCode, check.body).toBe(200);
    const { verifiedAt, version } = await profile();
    expect(verifiedAt).toBeTruthy();
    expect(version).toBeTruthy();
    expect((await profile()).availability).toBe('ready');
    await ctx.app.close();
    ctx = await buildApp(options);
    expect((await profile()).verifiedAt).toBe(verifiedAt);
    await ctx.app.close();
    await writeFile(join(data, 'agent-settings.json'), JSON.stringify({
      verified: { workbuddy: { at: verifiedAt, version: '0.0.0-old' } },
    }));
    ctx = await buildApp(options);
    expect((await profile()).availability).toBe('installed');
    expect((await profile()).verifiedAt).toBeUndefined();
  } finally {
    await ctx.app.close();
    await rm(data, { recursive: true, force: true });
  }
});

it('keeps one runtime catalog but scopes reads and switches to only the intended management surface', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const data = await mkdtemp(join(tmpdir(), 'agent-scope-'));
  const options = { logger: false as const, logPath: join(data, 'events.jsonl') };
  let ctx = await buildApp(options);
  try {
    const get = async (url: string) => (await ctx.app.inject(url)).json();
    const post = (url: string, payload?: object) => ctx.app.inject({ method: 'POST', url, payload });
    const original = await get('/api/agents');
    const input = { label: 'workbuddy', protocol: 'openai', baseUrl: 'https://example.org/v1', model: 'fixture' };
    const saved = await post('/api/model-providers', { ...input, apiKey: 'fixture-only-key' });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain('fixture-only-key');
    const [{ id }] = saved.json();
    expect(saved.json()).toMatchObject([{ id, enabled: true, hasKey: true }]);
    const mixed = await get('/api/agents');
    expect(mixed).toHaveLength(original.length + 1);
    expect(await get('/api/agents?scope=local')).toEqual(original);
    expect(await get('/api/agents?scope=api')).toEqual([mixed.at(-1)]);
    expect((await post('/api/agents/probe?scope=local')).json()).toEqual(original);
    expect((await post('/api/agents/probe?scope=api')).statusCode).toBe(400);
    for (const query of ['scope=', 'scope=other', 'scope=local&scope=api']) {
      expect((await ctx.app.inject('/api/agents?' + query)).statusCode).toBe(400);
      expect((await post('/api/agents/' + id + '/enabled?' + query, { enabled: false })).statusCode).toBe(400);
    }
    expect((await post('/api/agents/' + id + '/enabled?scope=local', { enabled: false })).statusCode).toBe(404);
    expect((await post('/api/agents/workbuddy/enabled?scope=api', { enabled: false })).statusCode).toBe(404);
    expect((await post('/api/agents/' + id + '/check?scope=local')).statusCode).toBe(422);
    expect(await get('/api/agents')).toEqual(mixed);
    expect((await post('/api/agents/workbuddy/enabled?scope=local', { enabled: false })).json()).toHaveLength(original.length);
    const change = '/api/agents/' + id + '/enabled';
    expect((await post(change + '?scope=api', { enabled: false })).json()).toMatchObject([{ id, enabled: false }]);
    const renamed = await post('/api/model-providers', { ...input, label: '改名', id, enabled: true });
    expect(renamed.json()).toMatchObject([{ id, enabled: false, hasKey: true }]);
    await ctx.app.close();
    ctx = await buildApp(options);
    expect(await get('/api/model-providers')).toEqual(renamed.json());
    expect(await get('/api/agents?scope=api')).toMatchObject([{ id, enabled: false }]);
    expect((await get('/api/agents?scope=local')).find((a: {id:string}) => a.id === 'workbuddy').enabled).toBe(false);
    expect((await ctx.app.inject('/api/agents/' + id + '/models')).statusCode).toBe(404);
    const legacy = await post(change, { enabled: true });
    expect(legacy.json()).toHaveLength(mixed.length);
    expect(legacy.body).not.toContain('fixture-only-key');
    expect(await get('/api/model-providers')).toMatchObject([{ id, enabled: true }]);
    expect((await post('/api/new-run/agents', { role:'design', agentId:id })).json().design.agentId).toBe(id);
    expect((await ctx.app.inject({ method: 'DELETE', url: '/api/model-providers/' + id })).json()).toEqual([]);
    expect(await get('/api/agents?scope=api')).toEqual([]);
  } finally {
    await ctx.app.close();
    await rm(data, { recursive: true, force: true });
  }
});
