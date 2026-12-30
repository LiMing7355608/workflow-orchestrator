import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AgentAvatar, agentTone } from '../src/components/agents/AgentIdentity';
import { MeetingMembers } from '../src/components/meetings/MeetingWorkspacePanels';
import { MeetingFlow } from '../src/components/meetings/MeetingFlow';
import { seedAgents } from '../src/data/agents';
import type { AgentInterval, MeetingView } from '../src/types/operations';

it('uses local client icons and a neutral fallback for unknown IDs', () => {
  expect(agentTone('gemini')).not.toBe(agentTone('claude'));
  expect(agentTone('constructor')).toBe('neutral');
  const html = renderToStaticMarkup(<AgentAvatar agentId="gemini" label="Gemini CLI" />);
  expect(html).toContain('/logos/gemini.svg');
  expect(html).toContain('data-agent-tone="sky"');
  const unknown = renderToStaticMarkup(<AgentAvatar agentId="custom" label="Custom" />);
  expect(unknown).not.toMatch(/<img|lucide-bot|agent-mood/);
  expect(unknown).toContain('lucide-terminal');
});

it('shares branded meeting cards and attributes a recorded call to its actual client', () => {
  const at = '2026-12-10T00:00:00.000Z';
  const room: MeetingView = {
    id: 'fixture', title: '决策会', status: 'draft', updatedAt: at, round: 1, agenda: '检查交付',
    mode: 'manual', workspaceRoot: 'fixture', revision: 1, turns: [], messages: [],
    host: { agentId: 'codex' }, roles: [{name:'复核员', responsibility:'核对测试', prompt:'', agentId:'claude'}],
  };
  const call: AgentInterval = {
    id: 'call1', agentId: 'gemini', agentLabel:'Gemini CLI', model:'gemini-fixture', lane:'复核员', role:'review',
    runId:'fixture', runTitle:'决策会', title:'复核', status:'completed', startedAt:at, finishedAt:at,
  };
  const common = { room, intervals: [call] };
  const roster = renderToStaticMarkup(<MeetingMembers {...common} agents={seedAgents} selected={null} onSelect={()=>{}} />);
  const topology = renderToStaticMarkup(<MeetingFlow {...common} catalogue={seedAgents} speaker={null} picked={null}
    onSpeaker={()=>{}} onTurn={()=>{}} onDecision={async()=>{}} onDelivery={()=>{}} onReview={()=>{}} />);
  // The original roster retains its provider-colored cards. The new orbit
  // has a single role satellite, where model identity and actual CLI source
  // remain independent instead of reusing the retired relay card surface.
  expect(roster).toContain('agent-brand-surface');
  expect(roster).toContain('data-agent-tone="sky"');
  expect(topology.match(/class="galaxy-member" data-member="role:复核员"/g)).toHaveLength(1);
  expect(topology).toContain('class="galaxy-hub"');
  expect(topology).not.toMatch(/class="relay-worker|class="relay-contact/);
  for (const html of [roster, topology]) {
    expect(html).not.toContain('/logos/claude.svg');
    expect(html).toContain('Gemini CLI');
    expect(html).toContain('gemini-fixture');
    expect(html).toContain('data-model-family="unknown"');
  }
  // Both role assignment and the monitor use independent source badges;
  // unknown model artwork still remains neutral, never the client's logo.
  expect(roster).toContain('/logos/gemini.svg');
  expect(roster).toContain('/logos/codex.svg');
  expect(topology).toContain('/logos/gemini.svg');
  expect(topology).toContain('/logos/codex.svg');
  expect(topology).toContain('data-model-mark="local-identifier"');
  expect(topology).toContain('data-client-mark="catalogue" data-client-id="gemini"');
});

it('never labels an unreported call with the role’s configured model or wrong client', () => {
  const room = { host: {agentId:'codex'}, roles:[{name:'产品策划',agentId:'claude',model:'wrong-configured-model',responsibility:'核验',prompt:''}] } as MeetingView;
  const call = {id:'c', runId:'r', role:'meeting', lane:'产品策划', agentId:'gemini', title:'差异复验 · 产品策划', status:'completed', startedAt:'2026-12-10T00:00:00Z'} as AgentInterval;
  const html = renderToStaticMarkup(<MeetingMembers room={room} agents={seedAgents} intervals={[call]} selected={null} onSelect={()=>{}}/>);
  expect(html).toContain('模型未回报');
  expect(html).toContain('/logos/gemini.svg');
  expect(html).not.toContain('wrong-configured-model');
  expect(html).toMatch(/差异复验<\/span>/);
  expect(html).toContain('差异复验 · 产品策划');
});

it('decorates actual live work without losing the provider or using a second status point', () => {
  const at='2026-12-13T08:03:13Z';
  const room:MeetingView={id:'test',title:'回放',status:'running',updatedAt:at,round:1,agenda:'确认方案',
    mode:'manual',workspaceRoot:'fixture',revision:1,turns:[],messages:[],host:{agentId:'codex'},
    roles:[{name:'研发',responsibility:'核验',prompt:'',agentId:'claude'}]};
  const call:AgentInterval={id:'a',agentId:'gemini',agentLabel:'Gemini',lane:'研发',role:'meeting',
    runId:room.id,runTitle:room.title,title:'复核',status:'running',startedAt:at};
  const markup=(calls:AgentInterval[])=>renderToStaticMarkup(<MeetingMembers room={room} intervals={calls} agents={seedAgents}
    selected={null} onSelect={()=>{}}/>);
  const live=markup([{...call,id:'b',status:'completed'},call]);
  expect(live).toContain('data-member-state="running"');
  expect(live).toContain('正在处理');
  expect(live).toContain('/logos/gemini.svg');
  expect(live).not.toContain('meeting-member-dot');
  const skipped=markup([{...call,status:'failed',skipped:true}]);
  expect(skipped).toContain('已跳过');
  expect(skipped).not.toContain('调用失败');
  expect(skipped).not.toContain('data-member-state="running"');
});
