import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { SpawnAgentRunner } from '../src/runners.js';

vi.mock('../src/probe.js', () => ({
  resolveExecutable: () => ({ command: process.execPath, prefixArgs: [], path: process.execPath }),
}));

it.each(['finishes', 'quiet', 'hard-cap', 'missing-terminal'] as const)(
  'requires an actual OpenCode outcome within a progress-aware review deadline (%s)',
  async mode => {
    const session = { type: 'step_start', sessionID: 'ses_demo' };
    const thinking = { type: 'text', part: { type: 'reasoning', text: 'PRIVATE' } };
    const pending = { type: 'tool_use', part: { tool: 'shell', state: { status: 'pending' } } };
    const output = { type: 'text', part: { type: 'text', text: 'public progress' } };
    const tokens = { type: 'step_finish', part: { reason: 'tool-calls', id: 'x', tokens: { input: 1 } } };
    const final = { type: 'step_finish', part: { reason: 'stop' } };
    const records = mode === 'quiet' ? [session, thinking, pending, tokens] : [output];
    const script = 'let n=0; const emit = (rows) => rows.forEach(r => console.log(JSON.stringify(r)));' +
      'const tick = setInterval(() => emit(' + JSON.stringify(records) + '.map(r=>r.part?.type===\'text\'?{...r,part:{...r.part,text:r.part.text+(n++)}}:r)), 60);' +
      (mode === 'finishes' ? 'setTimeout(() => { clearInterval(tick); emit(' + JSON.stringify([final]) + '); }, 830);' :
       mode === 'missing-terminal' ? 'setTimeout(() => clearInterval(tick), 220);' : '');
    const result = await new SpawnAgentRunner().run({
      runId: 'bounded-review', nodeId: mode, agentId: 'opencode', cwd: tmpdir(),
      bin: 'opencode', policy: 'default', timeoutMs: 650, progressGraceMs: 700,
      argv: ['opencode', '-e', script, '--', '--format', 'json'],
    }, () => {});
    if (mode === 'finishes') expect(result).toMatchObject({ ok: true, timedOut: false });
    if (mode === 'quiet') {
      expect(result).toMatchObject({ ok: false, timedOut: true,
        diagnostic: { timeoutSource: 'inactivity', limitMs: 650 } });
      expect(result.output).not.toMatch(/PRIVATE/);
    }
    if (mode === 'hard-cap') expect(result).toMatchObject({ ok: false, timedOut: true,
      diagnostic: { timeoutSource: 'overall', limitMs: 1350 } });
    if (mode === 'missing-terminal') expect(result).toMatchObject({ ok: false, timedOut: false,
      diagnostic: { kind: 'response' } });
  },
  10_000,
);
