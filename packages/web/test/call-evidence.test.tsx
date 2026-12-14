import { it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CallTranscript, scopedCallEvents } from '../src/components/run/CallTranscript';
import { evidenceNotice } from '../src/components/run/CallEvidence';
import type { AgentInterval } from '../src/types/operations';

it('binds check and planning text by call id even for delayed output, never by time proximity', () => {
  const at = '2026-11-26T01:00:00.000Z';
  const call: AgentInterval = { runId:'r', runTitle:'试运行', id:'one', agentId:'agent', agentLabel:'助手',
    role:'check', title:'核对', description:'本轮', status:'completed', startedAt:at, finishedAt:at };
  const row = { at, id:'1', type:'agent', agent:'助手', kind:'text', message:'本轮核对', callId:'one' } as const;
  const delayed = { ...row, id:'2', kind:'result' as const, agent:'agent', message:'本轮结果', at:'2026-11-26T01:00:02.000Z' };
  const events = [row, {...row,callId:'two',message:'另一轮'}, {...row,callId:undefined,message:'未归属'},
    {...row,nodeId:'n'}, {...row,agent:'其他'}, {...row,kind:'thinking' as const}, delayed];
  expect(scopedCallEvents({ id:'r',events },call)).toEqual([row,delayed]);
  const run = { id:'r', events } as import('../src/types/workflow').WorkflowRunDetail;
  const html = renderToStaticMarkup(<CallTranscript initial={call} run={run} onShowAll={()=>{}}/>);
  expect(html).toContain('本轮结果');
  expect(html).not.toMatch(/未归属|另一轮|未精确绑定|没有上报/);
  expect(scopedCallEvents({ id:'r', events: [{...row,callId:undefined}] },call)).toEqual([]);
});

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
