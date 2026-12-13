import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkspaceReadinessPanel } from '../src/components/run/WorkspaceReadinessPanel';
import { currentProbe, updateProbes, workspaceKey } from '../src/lib/workspace-probes';

function setup() {
  let records: ReturnType<typeof updateProbes> = new Map();
  const read = (root: string) => currentProbe(records, root);
  const start = (root: string, request: number) => {
    const key = workspaceKey(root);
    records = updateProbes(records, { type: 'begin', key, request });
    return (status: 'observed' | 'blocked' | 'notice' | null) => {
      const result = status && { checks: [{ label: '目标目录', status, detail: 'fixture' }] };
      records = updateProbes(records, { type: 'finish', key, request, result });
    };
  };
  return { read, start, html: (root: string) => renderToStaticMarkup(
    <WorkspaceReadinessPanel probe={read(root)} disabled={false} onInspect={() => {}} />) };
}

describe('directory preflight', () => {
  it('retains both rejections when A resolves after B and the user switches B→A→B', () => {
    const { read, start } = setup();
    const a = start('D:\\A', 1);
    start('D:\\B', 2)('blocked');
    a('blocked');
    expect(read('d:/B/').blocked).toBe(true);
    expect(read('D:\\A').blocked).toBe(true);
    expect(read(' D:\\B ').blocked).toBe(true);
    expect(read('D:\\C').phase).toBe('unchecked');
  });

  it('ignores an obsolete success on the same directory, including a duplicated callback', () => {
    const { read, start } = setup();
    const late = start('D:/B', 1);
    const latest = start('d:\\B', 2);
    latest('blocked');
    late('observed');
    latest('observed');
    expect(read('D:/B').phase).toBe('blocked');
  });

  it('retains a known block on timeout, clears it only after valid recheck', () => {
    const { read, start, html } = setup();
    start('/tmp/b', 1)('blocked');
    const end = start('/tmp/b', 2);
    expect(read('/tmp/b').blocked).toBe(true);
    expect(html('/tmp/b')).toContain('检查中');
    end(null);
    expect(read('/tmp/b')).toMatchObject({ phase: 'unavailable', blocked: true });
    expect(html('/tmp/b')).toContain('上次检查未通过');
    start('/tmp/b', 3)('observed');
    expect(read('/tmp/b')).toMatchObject({ phase: 'observed', blocked: false });
    expect(html('/tmp/b')).toContain('目录基本访问检查通过');
  });

  it('never promotes unreadable, new or unchecked directories to verified', () => {
    const { read, start, html } = setup();
    expect(html('/new')).toContain('未检查');
    start('/new', 1)(null);
    expect(read('/new')).toMatchObject({ phase: 'unavailable', blocked: false });
    start('/new', 2)('notice');
    expect(html('/new')).toContain('目标目录尚待创建');
    expect(read('/new').phase).toBe('notice');
    expect(read('/NEW').phase).toBe('unchecked');
  });
});
