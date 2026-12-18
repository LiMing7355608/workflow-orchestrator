import { DEFAULT_AGENT_PROFILES } from '@orchestrator/core';
import { expect, it } from 'vitest';
import { runTextTurn } from '../src/text-turn.js';
import { publicTurnActivity } from '../src/turn-activity.js';

it('only returns bounded labels, never private thoughts, raw logs, inputs or tool output', () => {
  expect(publicTurnActivity({kind:'thinking',text:'NEVER_ECHO'})).toContain('客户端报告');
  expect(publicTurnActivity({kind:'text',text:'NOISY RAW LOG'})).toBeUndefined();
  expect(publicTurnActivity({kind:'text',text:'NEVER_ECHO',publicText:true})).toBe('已收到公开回复片段');
  expect(publicTurnActivity({kind:'tool',toolName:'PowerShell',toolPhase:'tool_completed',text:'NEVER_ECHO'})).toBe('PowerShell 已返回');
  expect(publicTurnActivity({kind:'status',phase:'heartbeat'})).toBeUndefined();
});

it('reports native CLI total timeout and actionable context instead of the bare transport error', async () => {
  const profile = DEFAULT_AGENT_PROFILES.find(p => p.id === 'dsh-acp')!;
  await expect(runTextTurn({ async run() {
    return {ok:false, output:'', exitCode:null, timedOut:true, error:'timeout'};
  } }, profile, {runId:'r',nodeId:'n',prompt:'fixture',cwd:'fixture',longTurn:true})).rejects.toMatchObject({
    message: expect.stringContaining('本机调用已达到 900 秒时限。可缩短议题后重试此轮'),
    diagnostic: {kind:'timeout',timeoutSource:'overall',limitMs:900_000},
  });
});
