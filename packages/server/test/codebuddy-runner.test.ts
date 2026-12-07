import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { SpawnAgentRunner } from '../src/runners.js';

vi.mock('../src/probe.js', () => ({
  resolveExecutable: () => ({ command: process.execPath, prefixArgs: [], path: process.execPath }),
}));

it('reports missing CodeBuddy login even when the CLI exits with status zero', async () => {
  const run = await new SpawnAgentRunner().run({
    runId: 'login-check', nodeId: 'cli', agentId: 'workbuddy', cwd: tmpdir(),
    bin: 'codebuddy', timeoutMs: 5000, policy: 'default',
    argv: ['codebuddy', '-e', 'process.stderr.write("Authentication required. Please use /login command to sign in to your account")'],
  }, () => {});
  expect(run).toMatchObject({ ok: false, exitCode: 0, error: expect.stringContaining('/login') });
});
