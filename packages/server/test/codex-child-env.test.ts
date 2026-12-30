import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { SpawnAgentRunner } from '../src/runners.js';

import { cliChildEnv } from '../src/runners/child-env.js';
it('isolates local CLI workers from parent App runtime bindings without changing the requested policy or user configuration',()=>{
  const parent={CODEX_THREAD_ID:'parent',CODEX_HOME:'home',PATH:'tools',CODEX_PERMISSION_PROFILE:'workspace',codex_windows_registered_core:'parent',CODEX_MCP_PARENT_PID:'42'};
  expect(cliChildEnv(parent)).toEqual({CODEX_HOME:'home',PATH:'tools',CODEX_PERMISSION_PROFILE:'workspace'});
  expect(parent.CODEX_THREAD_ID).toBe('parent');
});
it('keeps OpenCode policy and CodeBuddy configuration in an explicitly scoped environment', () => {
  const config = { OPENCODE_PERMISSION: 'restricted', OPENCODE_CONFIG_DIR: 'custom', CODEBUDDY_CONFIG_DIR: 'profile' };
  expect(cliChildEnv({ ...config, CODEX_APP_TOOLS_PIPE_PATH: 'parent' })).toEqual(config);
});

vi.mock('../src/probe.js', () => ({
  resolveExecutable: () => ({ command: process.execPath, prefixArgs: [], path: process.execPath }),
}));

it.each(['opencode', 'workbuddy'])('isolates the spawned %s process', async agentId => {
  const env = { ...process.env, CODEX_THREAD_ID: 'parent', OPENCODE_PERMISSION: 'restricted', CODEBUDDY_CONFIG_DIR: 'profile' };
  const bin = agentId === 'workbuddy' ? 'codebuddy' : 'opencode';
  const events = bin === 'opencode'
    ? [{ type: 'text', part: { type: 'text', text: 'isolated' } }, { type: 'step_finish', part: { reason: 'stop' } }]
    : [{ type: 'result', subtype: 'success', is_error: false, result: 'isolated' }];
  const script = "if(process.env.CODEX_THREAD_ID || process.env.OPENCODE_PERMISSION !== 'restricted' || process.env.CODEBUDDY_CONFIG_DIR !== 'profile') process.exit(22);" +
    JSON.stringify(events) + '.forEach(row=>console.log(JSON.stringify(row)))';
  const result = await new SpawnAgentRunner(undefined, undefined, env).run({
    runId: 'isolation', nodeId: 'worker', agentId, bin, cwd: tmpdir(), policy: 'default', timeoutMs: 5000,
    argv: [bin, '-e', script, '--', ...(bin === 'opencode' ? ['--format', 'json'] : ['--output-format', 'stream-json'])],
  }, () => {});
  expect(result.ok).toBe(true);
  expect(result.output).toContain('isolated');
});
