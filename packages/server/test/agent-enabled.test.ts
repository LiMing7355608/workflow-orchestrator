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
