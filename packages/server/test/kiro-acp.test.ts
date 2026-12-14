import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { DEFAULT_AGENT_PROFILES, buildAgentArgv } from '../../core/src/agents.js';
import { resolveExecutable } from '../src/probe.js';
import { RoutingAgentRunner, transportResolver } from '../src/runners/routing.js';

vi.mock('../src/probe.js', () => ({ resolveExecutable: vi.fn() }));
const cases = [
  { id: 'antigravity-acp', bin: 'agy', args: ['acp'] },
  { id: 'junie-acp', bin: 'junie', args: ['--acp', 'true'] },
  { id: 'kiro-acp', bin: 'kiro-cli', args: ['acp', '--agent-engine', 'v3', '--workspace-trust=untrusted'] },
  { id: 'vibe-acp', bin: 'vibe-acp', args: [] },
];

it.each(cases)('$id never forwards user text, model or automatic approvals on argv', ({ id, bin, args }) => {
  const profile = DEFAULT_AGENT_PROFILES.find(agent => agent.id === id)!;
  expect(profile).toMatchObject({ enabled: false, availability: 'missing', transport: 'acp',
    launch: { bin, stdin: true }, capabilities: { resume: false } });
  for (const policy of ['default', 'auto', 'accept-edits', 'bypass-permissions'] as const) {
    expect(buildAgentArgv(profile, { policy, prompt: 'PRIVATE_TASK', model: 'MODEL' })).toEqual([bin, ...args]);
  }
});

// Local JSON-RPC peer only: no provider binary, login, account or network.
const peer = (args: string[]) => String.raw`
const send = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }));
let pending;
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params, result } = JSON.parse(line);
  if (JSON.stringify(process.argv.slice(1)) !== JSON.stringify(${JSON.stringify(args)})) process.exit(1);
  if (method === 'initialize') send({ id, result: { protocolVersion: params.protocolVersion, agentCapabilities: {} } });
  if (method === 'session/new') send({ id, result: { sessionId: 'local' } });
  if (method === 'session/prompt') {
    pending = id;
    send({ id: 'permission', method: 'session/request_permission', params: {
      sessionId: 'local', toolCall: { toolCallId: 't', title: 'example' },
      options: [{ kind: 'allow_once', optionId: 'yes', name: 'Allow' }, { kind: 'reject_once', optionId: 'no', name: 'Deny' }]
    }});
    for (const [sessionUpdate, text] of [['agent_thought_chunk', 'HIDDEN'], ['agent_message_chunk', 'public']]) {
      send({ method: 'session/update', params: { sessionId: 'local', update: { sessionUpdate, content: { type: 'text', text } } } });
    }
    if (params.prompt[0].text !== 'PRIVATE_TASK') process.exit(1);
  }
  if (id === 'permission') send({ id: pending, result: { stopReason: result?.outcome?.optionId === 'no' ? 'end_turn' : 'cancelled' } });
});
`;

it.each(cases)('routes $id through ACP, denies permission and publishes only public text', async ({ id, bin, args }) => {
  const profile = DEFAULT_AGENT_PROFILES.find(agent => agent.id === id)!;
  vi.mocked(resolveExecutable).mockResolvedValue({ command: process.execPath, prefixArgs: ['-e', peer(args), '--'], path: process.execPath });
  const runner = new RoutingAgentRunner(transportResolver(() => [profile]));
  let output = '';
  const result = await runner.run({
    runId: 'offline', nodeId: 'sample', agentId: profile.id, bin: profile.launch.bin, cwd: tmpdir(),
    timeoutMs: 4500, policy: 'default', argv: buildAgentArgv(profile), stdin: 'PRIVATE_TASK',
  }, chunk => { output += chunk; });
  expect(resolveExecutable).toHaveBeenCalledWith(bin);
  expect(result.ok, result.error).toBe(true);
  expect(output).toContain('public');
  expect(output + result.output).not.toMatch(/HIDDEN|PRIVATE_TASK/);
}, 10000);
