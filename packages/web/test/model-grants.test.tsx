import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { seedAgents } from '../src/data/agents';
import { ModelGrantEditor } from '../src/components/run/ModelGrantEditor';
import { GrantedRetry, ModelAssignmentPreview } from '../src/components/run/ModelAssignmentPreview';
import { grantAgents, grantIssue, grantMismatch, grantReadiness, assignedGrant } from '../src/lib/model-grants';
import type { AgentProfile, ModelGrants } from '../src/types/agent';

const agent: AgentProfile = { ...seedAgents[0]!, id: 'claude', transport: 'claude-sdk', enabled: true, availability: 'ready' };
const simple = { ...agent, id: 'other', label: 'Second CLI', transport: 'cli' as const };
const observer = { ...agent, id: 'observer', capabilities: { ...agent.capabilities, tools: false } };
const grants: ModelGrants = {
  implement: [{ agentId: agent.id, model: 'alpha', reasoning: 'medium' }, { agentId: simple.id, model: 'beta' }],
  review: [{ agentId: agent.id, model: 'alpha', reasoning: 'high' }, { agentId: agent.id, model: 'alpha' }],
};
const tasks = [
  { id: 'design', type: 'implement', title: '页面实现', agentId: 'other', modelSlot: 'I2' },
  { id: 'check', type: 'review', title: '交叉核对', agentId: 'claude', modelSlot: 'R1' },
  { id: 'decision', type: 'approval', title: '人工验收' },
];

describe('PM model grants', () => {
  it('offers only explicit CLI candidates; implementation needs file tools', () => {
    const choices: AgentProfile[] = [agent, simple, observer, { ...agent, transport: 'http-model' },
      { ...agent, availability: 'missing' }, { ...agent, enabled: false }, { ...simple, launch: { ...simple.launch, modelArgs: undefined } }];
    expect(grantAgents(choices, 'implement')).toEqual([agent, simple]);
    expect(grantAgents(choices, 'review')).toEqual([agent, simple, observer]);
  });
  it('keeps both roles mandatory; removed clients are no longer valid', () => {
    expect(grantReadiness(grants, [agent, simple])).toBe('');
    expect(grantReadiness({ ...grants, review: [] }, [agent, simple])).toContain('审查');
    expect(grantReadiness({ ...grants, implement: [] }, [agent, simple])).toContain('实现');
    expect(grantReadiness(grants, [agent])).toContain('I2');
  });
  it('accepts distinct effort grants, never duplicate tuples, empty, malformed or overlarge libraries', () => {
    expect(grantIssue(agent, grants.review[1]!, [grants.review[0]!])).toBe('');
    expect(grantIssue(agent, grants.review[0]!, grants.review)).toContain('已经');
    expect(grantIssue(agent, { agentId: agent.id, model: '' }, [])).toContain('模型 ID');
    expect(grantIssue(simple, { agentId: simple.id, model: 'bad model' }, [])).toContain('空格');
    expect(grantIssue(simple, { agentId: simple.id, model: 'beta', reasoning: 'high' }, [])).toContain('档位');
    expect(grantIssue(agent, grants.review[1]!, Array(8).fill(grants.review[0]))).toContain('8 组');
  });
  it('maps exact per-role slot and client identity, never falling back to the first grant', () => {
    expect(assignedGrant(grants, tasks[0]!)).toEqual(grants.implement[1]);
    expect(grantMismatch(grants, tasks)).toBe(false);
    for (const patch of [{ modelSlot: 'I3' }, { modelSlot: 'R1' }, { modelSlot: '' }, { agentId: agent.id }])
      expect(grantMismatch(grants, [{ ...tasks[0]!, ...patch }])).toBe(true);
    expect(grantMismatch(undefined, tasks)).toBe(false);
  });
  it('previews allowed groups separately from tasks, including unused grants and invalid bindings', () => {
    const preview = (nodes: typeof tasks) => renderToStaticMarkup(
      <ModelAssignmentPreview grants={grants} tasks={nodes} draft onNode={vi.fn()} />);
    const html = preview(tasks);
    expect(html).toContain('模型分配预览');
    expect(html).toContain('data-assignment-slot="I2"');
    expect(html).toContain('data-assignment-slot="R1"');
    expect(html).toContain('页面实现');
    expect(html).toContain('未分配');
    expect(html).not.toContain('人工验收');
    expect(preview([{ ...tasks[0]!, modelSlot: 'R1' }])).toContain('无法匹配已授权的模型');
  });
  it('exposes the exact depth and prevents a free-text review retry under a delegated plan', () => {
    const html = renderToStaticMarkup(<GrantedRetry grants={grants} disabled={false} onRetry={vi.fn()} />);
    expect(html).toContain('value="R1"');
    expect(html).toContain('high');
    expect(html).toContain('value="R2"');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('beta');
  });
  it('renders a compact pick-and-add control and exact IDs, without authorizing anything automatically', () => {
    const render = (values: ModelGrants) => renderToStaticMarkup(<ModelGrantEditor agents={[agent, simple]}
      grants={values} onChange={vi.fn()} workspaceRoot="" replay={false} />);
    const empty = render({ implement: [], review: [] });
    expect(empty).toContain('尚未授权实现模型');
    expect(empty).toContain('尚未授权审查模型');
    expect(empty).toContain('选择明确的模型');
    expect(empty).not.toContain('data-grant-slot');
    const html = render(grants);
    expect(html.match(/data-grant-slot=/g)).toHaveLength(4);
    expect(html).toContain('设为实现首选 I2');
    expect(html).toContain('移除审查 R2');
  });
  it('opens only the unfilled role and does not run a picker when both roles are complete', () => {
    const one = { implement: grants.implement.slice(0, 1), review: grants.review.slice(0, 1) };
    const render = (values: ModelGrants, template = false) => renderToStaticMarkup(<ModelGrantEditor agents={[agent]}
      grants={values} onChange={vi.fn()} workspaceRoot="" replay={false} template={template} />);
    const unfinished = render({ ...one, review: [] });
    expect(unfinished).toContain('aria-label="审查 CLI"');
    expect(unfinished).not.toContain('aria-label="实现 CLI"');
    const html = render(one);
    expect(html.match(/仅此一组/g)).toHaveLength(2);
    expect(html).not.toContain('<select');
    expect(html).toContain('编辑实现 I1');
    expect(html).toContain('编辑审查 R1');
    expect(html).toContain('添加实现模型');
    expect(html).not.toContain('固定分配');
    expect(render(one, true)).not.toContain('data-grant-add');
  });

  it('shows template conflicts without dropping grants, adding new ones, or changing the preferred slot', () => {
    const html = renderToStaticMarkup(<ModelGrantEditor agents={[agent, simple]} template
      grants={grants} onChange={vi.fn()} workspaceRoot="" replay={false} />);
    expect(html.match(/data-grant-slot=/g)).toHaveLength(4);
    expect(html.match(/请移除多余的组合/g)).toHaveLength(2);
    expect(html).toContain('移除实现 I1');
    expect(html).toContain('移除审查 R2');
    expect(html).not.toContain('data-grant-add');
    expect(html).not.toContain('设为实现首选');
  });

  it('keeps unavailable clients visible and removable, and caps each grant list independently', () => {
    const full = Array.from({ length: 8 }, (_, i) => ({ agentId: simple.id, model: 'provider/' + i }));
    const html = renderToStaticMarkup(<ModelGrantEditor agents={[agent]} grants={{ implement: full, review: grants.review }}
      onChange={vi.fn()} workspaceRoot="" replay={false} />);
    expect(html).toContain('请先选择可用的 CLI');
    expect(html).toContain('移除实现 I8');
    expect(html).not.toContain('添加实现模型');
    expect(html).toContain('添加审查模型');
    expect(html).toContain('8 组候选');
  });
});
