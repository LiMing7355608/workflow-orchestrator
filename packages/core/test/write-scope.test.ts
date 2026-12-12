import { describe, expect, it } from 'vitest';
import { planAdmission, selectCompatibleBatch, writeScopeConflict } from '../src/write-scope.js';
const writer = (id: string, ...files: string[]) => ({ id, files, type: 'implement' as const });
const root = writer('active', 'Src\\Api/**');
describe('write-scope admission', () => {
  it('compares case-insensitive complete segments and normalizes separators', () => {
    expect(writeScopeConflict(root, writer('x', './src//API/server.ts'))).toBe(true);
    expect(writeScopeConflict(root, writer('x', 'src/api2/server.ts'))).toBe(false);
    expect(writeScopeConflict(writer('a','src/api-*.ts'), writer('b','src/api-v1.ts'))).toBe(true);
  });
  it.each([[], [''], ['../escape'], ['D:\\repo'], ['\\\\unc\\repo'], ['**/*.ts'], ['a/../b']])('serializes an unknown writer scope', (...files) => {
    expect(writeScopeConflict(root, writer('unknown', ...files))).toBe(true);
  });
  it('admits nonwriting control nodes while reserving merge as a whole-tree writer', () => {
    for (const type of ['approval','review','route'] as const)
      expect(writeScopeConflict(root, {id:'x', type, files:[]})).toBe(false);
    expect(writeScopeConflict(root, {id:'merge', type:'route', action:'merge', files:[]})).toBe(true);
  });
  it('skips active or conflicting candidates without starving independent ready work', () => {
    const a = writer('a','src/api/a'), b = writer('b','ui/bin'), c = writer('c','ui/bin/a'), d = writer('d','ui/other');
    expect(selectCompatibleBatch([root,a,b,c,b,d],[root],3).map(n=>n.id)).toEqual(['b','d']);
    expect(selectCompatibleBatch([a,b],[root],1)).toEqual([]);
  });
});

it('explains actual and projected reservations with the normalized blocking path', () => {
  const a = writer('a','ui/'), b = writer('b','UI/index.html'), c = writer('c','lib/c');
  const { picked, preview } = planAdmission([root, a, b, c, writer('x','src/api/routes')], [root], 2);
  expect(picked).toEqual([a]);
  expect(preview).toEqual({ limit:2, occupied:['active'], eligible:['a'], waiting:[
    {id:'b', reason:'write', blocker:'a', scope:'ui'},
    {id:'c', reason:'capacity'},
    {id:'x', reason:'write', blocker:'active', scope:'src/api'},
  ] });
});

it('preserves a control boundary in either direction while a worker is active', () => {
  const review = { id:'r', type:'review' as const, files:[] };
  expect(planAdmission([review], [root], 4).preview.waiting).toEqual([{id:'r',reason:'boundary'}]);
  expect(planAdmission([root], [review], 4).preview.waiting).toEqual([{id:'active',reason:'boundary'}]);
});
