import { describe, expect, it } from 'vitest';
import { runtimeRepairGoal } from '../src/app-runtime-repair.js';

describe('runtime repair draft', () => {
  it('pins an existing run and commit and identifies the failed stage', () => {
    const commit = 'a'.repeat(40);
    const goal = runtimeRepairGoal({ runId: 'demo-1', commit, kind: 'fullstack', phase: 'backend', code: 1 });
    expect(goal).toContain(`原运行：demo-1；交付提交：${commit}`);
    expect(goal).toContain('启动后端（退出码 1）');
    expect(goal).toContain('不改写原运行');
  });

  it('does not copy untrusted identifiers, injected instructions or non-numeric exit codes', () => {
    const goal = runtimeRepairGoal({
      runId: 'demo\nUNTRUSTED', commit: 'UNTRUSTED', kind: 'vite', phase: 'install', code: Number.NaN,
      ...{ logs: ['UNTRUSTED'] },
    });
    expect(goal).not.toContain('UNTRUSTED');
    expect(goal).not.toContain('NaN');
    expect(goal).toContain('安装项目依赖');
  });
});
