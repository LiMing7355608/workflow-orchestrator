import { it, expect } from 'vitest';
import { scopedCallEvents } from '../src/components/run/CallTranscript';
import { evidenceNotice } from '../src/components/run/CallEvidence';
import type { AgentInterval } from '../src/types/operations';

it('never assigns an adjacent or unbound node event by timestamp', () => {
  const at = '2026-11-26T01:00:00.000Z';
  const call = { runId:'r',nodeId:'n',id:'one',agentId:'agent',startedAt:at,finishedAt:at } as AgentInterval;
  const row = { at, id:'1',type:'agent',agent:'agent',nodeId:'n',kind:'text',message:'A',callId:'one' } as const;
  const events = [row,{...row,callId:'two'}, {...row,callId:undefined}, {...row,nodeId:'b'}, {...row,agent:'other'}];
  expect(scopedCallEvents({id:'r',events},call)).toEqual([row]);
  expect(scopedCallEvents({id:'other',events},call)).toEqual([]);
  const scope = { runId:'r',nodeId:'n',callId:'one',agentId:'agent',events:[],truncated:false };
  expect(evidenceNotice({...scope,binding:'unassigned'})).toContain('未绑定');
  expect(evidenceNotice({...scope,binding:'admission-v1'})).toContain('暂无公开输出');
  expect(evidenceNotice({...scope,binding:'admission-v1',truncated:true})).toContain('部分');
  expect(evidenceNotice(null)).toContain('无法核对');
});
