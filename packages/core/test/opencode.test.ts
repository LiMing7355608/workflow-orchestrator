import { describe, expect, it } from 'vitest';
import { DEFAULT_AGENT_PROFILES, buildAgentArgv } from '../src/agents.js';
import { createParser } from '../src/parsers.js';

describe('OpenCode 1.19.6 integration', () => {
  const profile = DEFAULT_AGENT_PROFILES.find(agent => agent.id === 'opencode')!;
  it('preserves a multiline prompt and explicit model and session as separate arguments', () => {
    const prompt = '中文目录\n$HOME; echo "hello"';
    const argv = buildAgentArgv(profile, { prompt, workdir: '/tmp/中文 space', model: 'provider/model', session: 'ses_example', resume: true });
    expect(argv).toEqual(['opencode', 'run', prompt, '--format', 'json', '--dir', '/tmp/中文 space', '-m', 'provider/model', '--session', 'ses_example']);
    expect(profile.configFiles).toBeUndefined();
  });
  it('uses auto only for the requested policies', () => {
    expect(buildAgentArgv(profile, { prompt: 'test' })).not.toContain('--auto');
    expect(buildAgentArgv(profile, { prompt: 'test', policy: 'auto' })).toContain('--auto');
  });
  it('buffers partial protocol lines and surfaces tool failure', () => {
    const parser = createParser('opencode-json');
    expect(parser.push('{"type":"tool_use","part":{"state":')).toEqual([]);
    expect(parser.push('{"status":"error","error":"permission denied"}}}\n'))
      .toEqual([{kind: 'error', text: 'permission denied'}]);
    expect(parser.finish()).toEqual([]);
  });
  it('captures native session and usage with text output', () => {
    const parser = createParser('opencode-json');
    const events = parser.push('{"type":"step_start","sessionID":"ses_owned","part":{}}\n' +
      '{"type":"text","part":{"text":"OK"}}\n');
    expect(events).toContainEqual({kind: 'session', sessionId: 'ses_owned'});
    expect(events).toContainEqual({kind: 'text', text: 'OK'});
  });
});
