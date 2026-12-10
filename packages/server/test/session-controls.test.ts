import { describe, expect, it } from 'vitest';
import type { AgentProfile } from '@orchestrator/core';
import { executionSessionResume, sessionControls } from '../src/session-controls.js';

const profile = (extra: Partial<AgentProfile> = {}) => ({
  id: 'test-adapter', transport: 'codex-app-server', availability: 'ready', enabled: true,
  capabilities: { streaming: true, resume: true, structured: true, tools: true },
  session: { derive: 'hooked', resumeArgs: [] }, ...extra,
} as AgentProfile);
const capture = { type: 'implement' as const, nativeSessionId: 'internal', nativeSessionAgentId: 'test-adapter' };

describe('session capability projection', () => {
  it('requires an available supported adapter and recorded native-session owner match', () => {
    expect(executionSessionResume(profile(), capture)).toBe('attempt');
    expect(executionSessionResume(profile({ transport: 'acp' }), capture)).toBe('handshake');
    expect(executionSessionResume(profile({ session: { derive: 'uuidv5', resumeArgs: ['--resume', '{session}'] } }), capture)).toBe('none');
    expect(executionSessionResume(profile({ availability: 'missing' }), capture)).toBe('none');
    expect(executionSessionResume(profile({ transport: 'cli' }), capture)).toBe('none');
    expect(executionSessionResume(profile({ capabilities: { ...profile().capabilities, resume: false } }), capture)).toBe('none');
    expect(executionSessionResume(profile(), { ...capture, nativeSessionAgentId: undefined })).toBe('none');
    expect(executionSessionResume(profile(), { ...capture, nativeSessionAgentId: 'reassigned' })).toBe('none');
    expect(executionSessionResume(profile(), { ...capture, nativeSessionId: undefined })).toBe('none');
  });

  it('does not convert execution stream into transcript tokens or unsupported steering', () => {
    expect(sessionControls({ surface: 'node', agent: profile(), node: capture, pending: false }))
      .toMatchObject({ executionStream: true, progress: 'none', replyDelivery: 'final', canSteer: false, canStop: false });
    expect(sessionControls({ surface: 'node', agent: profile(), node: capture, pending: false, simulated: true }))
      .toMatchObject({ executionStream: false, executionResume: 'none' });
    expect(sessionControls({ surface: 'role', agent: profile(), pending: false }))
      .toMatchObject({ progress: 'activity', executionResume: 'none', nextExecutionNote: false, canStop: false });
    expect(sessionControls({ surface: 'role', agent: profile({ capabilities: { ...profile().capabilities, streaming: false } }), pending: false }))
      .toMatchObject({ progress: 'none', replyDelivery: 'final' });
  });
});
