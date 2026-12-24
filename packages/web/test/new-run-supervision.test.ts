import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRun, startRunIteration, type CreateRunInput } from '../src/lib/api';
import { seedAgents } from '../src/data/agents';

afterEach(() => vi.unstubAllGlobals());

const common: CreateRunInput = { title: 'fixture', goal: 'fixture goal', workspaceRoot: 'C:/fixture' };

describe('mandatory PM supervision on new run requests', () => {
  it.each([...seedAgents.map(agent => agent.id), 'api-fixture'])('pins supervision independently of the selected PM %s', async plannerAgentId => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ id: 'test-run' }));
    vi.stubGlobal('fetch', fetchMock);
    const input: CreateRunInput = { ...common, plannerAgentId, roleModels: { plan: 'fixture-model' }, roleReasoning: { plan: 'high' } };
    // Even an old caller passing an opt-out at runtime cannot disable supervision in the workbench API.
    const legacy = { ...input, supervisorEnabled: false } as unknown as CreateRunInput;
    expect((await createRun(legacy)).ok).toBe(true);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/runs');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({ ...input, supervisorEnabled: true });
  });

  it.each([
    { specId: 'spec-fixture' },
    { templateId: 'template-fixture', templateRevision: 'a'.repeat(64) },
    { sourceMeetingId: 'meeting-fixture', sourceMeetingRevision: 1, sourceMeetingRound: 1, sourceMeetingTrial: true },
    {},
  ])('does not lose supervision, model grants, or intake metadata for %o', async intake => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ id: 'test-run' }));
    vi.stubGlobal('fetch', fetchMock);
    const input: CreateRunInput = { ...common, ...intake, plannerAgentId: 'codex', reviewPlan: true,
      modelGrants: { implement: [{ agentId: 'codex', model: 'implementation' }], review: [{ agentId: 'claude', model: 'review' }] } };
    expect((await createRun(input)).ok).toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({ ...input, supervisorEnabled: true });
  });

  it('also enables supervision when creating the next iteration of a prior run', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ id: 'new-run' }));
    vi.stubGlobal('fetch', fetchMock);
    await startRunIteration('parent', ' 新需求 ', 'a'.repeat(40));
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({ iterateFrom: 'parent', title: '新需求', goal: '新需求',
      expectedIterationCommit: 'a'.repeat(40), supervisorEnabled: true });
  });
});
