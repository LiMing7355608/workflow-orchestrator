import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { RunHeader } from '../src/components/run/RunHeader';
import { getRunDetail } from '../src/data/run-detail';
import type { WorkflowRunDetail } from '../src/types/workflow';

const fixture = getRunDetail('run-collab-core')!;

function renderHeader(overrides: Partial<WorkflowRunDetail>, allowCompare = false, allowRecovery = false) {
  return renderToStaticMarkup(
    <StaticRouter location="/runs/run-collab-core">
      <RunHeader run={{ ...fixture, ...overrides }} allowCompare={allowCompare} allowRecovery={allowRecovery} onInspectFailure={() => {}} />
    </StaticRouter>,
  );
}

describe('RunHeader', () => {
  it('identifies the requirements revision used by the run, not a software release', () => {
    const html = renderHeader({ specVersion: 'v1.0' });
    expect(html).toContain('需求版本 v1.0');
    expect(html).toContain('本次运行采用的需求文档版本');
    expect(renderHeader({ specVersion: '' })).toContain('需求版本 未记录');
  });

  it('keeps a long title identifiable and renders progress and the stop action separately', () => {
    const title = '简易计算器（Windows 标准模式 · 前后端分离）设计规格及验收方案';
    const html = renderHeader({ title, status: 'running', progress: 36 });
    expect(html).toContain(`title="${title}">${title}</h1>`);
    expect(html).toContain('aria-label="返回运行记录"');
    expect(html).toContain('>运行中</span>');
    expect(html).toContain('>停止</button>');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="36"');
    expect(html).toContain('aria-label="运行阶段"');
  });


  it('preselects the recorded parent only on a real run with a task graph', () => {
    expect(renderHeader({})).not.toContain('data-run-compare-entry');
    const real = renderHeader({ iteration: { parentRunId: 'run-parent', generation: 2, baseCommit: 'a'.repeat(40) } }, true);
    expect(real).toContain('/runs/run-collab-core/compare?baseline=run-parent');
    expect(renderHeader({ iteration: undefined }, true)).toContain('/runs/run-collab-core/compare');
    expect(renderHeader({ nodes: [] }, true)).not.toContain('data-run-compare-entry');
    expect(renderHeader({ recoveryIssue: { kind: 'inconsistent-completion', eventNumber: 3 } }, true)).not.toContain('data-run-compare-entry');
  });


  it('opens recovery for real interrupted or failed work without replacing failure evidence', () => {
    const recoverable = renderHeader({ status: 'failed' }, false, true);
    expect(recoverable).toContain('/runs/run-collab-core/recovery');
    expect(recoverable).toContain('>核对失败节点</button>');
    expect(renderHeader({ status: 'paused' }, false, true)).toContain('data-run-recovery-entry');
    expect(renderHeader({ status: 'failed' })).not.toContain('data-run-recovery-entry');
    expect(renderHeader({ status: 'failed', nodes: [] }, false, true)).not.toContain('data-run-recovery-entry');
    expect(renderHeader({ status: 'failed', recoveryIssue: { kind: 'inconsistent-completion', eventNumber: 3 } }, false, true))
      .not.toContain('data-run-recovery-entry');
  });

  it('retains the distinct retry actions and has no stop button when complete', () => {
    expect(renderHeader({ status: 'failed' })).toContain('>核对失败节点</button>');
    expect(renderHeader({ status: 'failed' })).not.toContain('>重试失败节点</button>');
    expect(renderHeader({ status: 'failed', nodes: [] })).toContain('>重新拆解</button>');
    expect(renderHeader({ status: 'paused' })).toContain('>继续</button>');
    expect(renderHeader({ status: 'completed' })).not.toContain('>停止</button>');
  });
});
