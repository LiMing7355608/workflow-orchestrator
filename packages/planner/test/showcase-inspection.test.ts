import { readFileSync } from 'node:fs';
import { DEFAULT_AGENT_PROFILES } from '@orchestrator/core';
import { describe, expect, it } from 'vitest';
import { parseDag, validateDag } from '../src/index';

function example() {
  return parseDag(JSON.parse(readFileSync(new URL('../../../docs/showcase/inspection-app-dag.json', import.meta.url), 'utf8')));
}

const illustrativeCatalog = DEFAULT_AGENT_PROFILES.map(profile => ({ ...profile, enabled: true }));

describe('巡点 App 演示任务图', () => {
  it('接受仓库示例的并行写入范围、工件声明和交付链', () => {
    const dag = example();
    expect(dag.nodes.filter(node => node.dependsOn.length === 1 && node.dependsOn[0] === 'contract')
      .map(node => node.id)).toEqual(['field-ui', 'offline-queue', 'mock-sync']);
    expect(validateDag(dag, illustrativeCatalog, { requireDeliverables: true })).toEqual({ ok: true, issues: [] });
  });

  it('示例中两个并行执行者接触同一文件时拒绝冻结', () => {
    const dag = example();
    dag.nodes.find(node => node.id === 'offline-queue')!.files.push('apps/field/src/inspection.tsx');
    expect(validateDag(dag, illustrativeCatalog, { requireDeliverables: true }).issues
      .some(issue => issue.kind === 'file-conflict' && issue.nodeIds.includes('field-ui'))).toBe(true);
  });

  it('模拟服务产物就绪不能绕开人工审批', () => {
    const dag = example();
    dag.nodes.find(node => node.id === 'merge')!.dependsOn = ['review'];
    expect(validateDag(dag, illustrativeCatalog, { requireDeliverables: true }).issues
      .some(issue => issue.kind === 'incomplete-delivery' && issue.nodeIds.includes('merge'))).toBe(true);
  });
});
