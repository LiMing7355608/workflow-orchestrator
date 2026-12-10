import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import type { RunFacts } from '@orchestrator/core';
import { safeParseDag, type Dag } from '@orchestrator/planner';
import { z } from 'zod';
import { dagFromFacts } from './amend.js';
import { isMissing, ownedPath, readOptional, writeAtomic } from './project-files.js';

export const templateIdSchema = z.string().uuid();

interface WorkflowTemplate {
  schemaVersion: 1;
  id: string;
  name: string;
  createdAt: string;
  requireDeliverables: boolean;
  dag: Dag;
}

function summary({ id, name, createdAt, requireDeliverables, dag }: WorkflowTemplate) {
  return { id, name, createdAt, requireDeliverables, nodeCount: dag.nodes.length };
}

/** Copies the reusable plan, never the goal, workspace, sessions or execution evidence. */
export function templateDag(run: RunFacts, name: string): Dag {
  const plan = dagFromFacts(run);
  return {
    ...plan,
    title: name,
    summary: '',
    nodes: plan.nodes.map(({ agentId: _agent, executor: _actor, ...node }) => node),
  };
}

const storedSchema = z.object({
  schemaVersion: z.literal(1),
  id: templateIdSchema,
  name: z.string().trim().min(1).max(80),
  createdAt: z.string(),
  requireDeliverables: z.boolean(),
  dag: z.unknown(),
});

export class WorkflowTemplates {
  constructor(private readonly data: string) {}

  async get(id: string): Promise<WorkflowTemplate | undefined> {
    if (!templateIdSchema.safeParse(id).success) return undefined;
    const raw = await readOptional(await ownedPath(this.data, 'workflow-templates', id + '.json'));
    if (!raw) return undefined;
    try {
      const item = storedSchema.safeParse(JSON.parse(raw));
      if (!item.success || item.data.id !== id) return undefined;
      const dag = safeParseDag(item.data.dag);
      return dag.success ? { ...item.data, dag: dag.data } : undefined;
    } catch {
      return undefined;
    }
  }

  async list() {
    const directory = await ownedPath(this.data, 'workflow-templates');
    const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
    const result = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const template = await this.get(entry.name.slice(0, -5));
      if (template) result.push(summary(template));
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name));
  }

  async save(run: RunFacts, name: string, now: string) {
    const id = randomUUID();
    const record: WorkflowTemplate = {
      schemaVersion: 1,
      id,
      name,
      createdAt: now,
      requireDeliverables: Boolean(run.requireDeliverables),
      dag: templateDag(run, name),
    };
    const path = await ownedPath(this.data, 'workflow-templates', id + '.json');
    await writeAtomic(path, JSON.stringify(record, null, 2) + '\n');
    return summary(record);
  }
}
