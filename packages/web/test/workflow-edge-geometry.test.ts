import { describe, expect, it } from 'vitest';
import { forwardDependencyCurve as path, sharedDependencyRails } from '../src/components/run/workflow-edge-geometry';

describe('workflow dependency drawing', () => {
  it.each([[100, 10, 380, 51], [500, 0, 50, 200], [90, 200, 90, 201], [-320, -60, 80, -21]])(
    'preserves port locations, vertical tangents and forward travel (%i,%i) -> (%i,%i)',
    (x0, y0, x1, y1) => {
      const curve = path(x0, y0, x1, y1, 'bottom', 'top');
      const values = curve?.match(/-?\d+(?:\.\d+)?/g)?.map(Number);
      expect(curve).toMatch(/^M .* C /);
      expect(values?.slice(0, 3)).toEqual([x0, y0, x0]);
      expect(values?.slice(6)).toEqual([x1, y1]);
      expect(values?.[4]).toBe(x1);
      expect(values![3]).toBeGreaterThan(y0);
      expect(values![3]).toBeLessThanOrEqual(values![5]!);
      expect(values![5]).toBeLessThan(y1);
    },
  );
  it('keeps existing routing for backwards, lateral and co-located ports', () => {
    expect(path(100, 90, 140, 20, 'bottom', 'top')).toBeUndefined();
    expect(path(100, 90, 140, 90, 'bottom', 'top')).toBeUndefined();
    expect(path(100, 0, 140, 90, 'right', 'left')).toBeUndefined();
  });
});

describe('dependency rail grouping',()=>{
  const positions = new Map([['logic',{x:0,y:0}],['render',{x:280,y:0}],['shell',{x:280,y:150}],['test',{x:0,y:150}]]);
  const group = ['logic','render'].flatMap(source=>['shell','test'].map(target=>({id:source+'-'+target,source,target,state:'passed'})));
  it('draws a shared relationship with one rail, two inbound and two outbound stems',()=>{
    const rails = sharedDependencyRails(group,positions);
    expect([...rails.keys()].sort()).toEqual(group.map(e=>e.id).sort());
    const pieces=[...rails.values()];
    expect(pieces.filter(x=>x.span)).toHaveLength(1);
    expect(pieces.filter(x=>x.from)).toHaveLength(2);
    expect(pieces.filter(x=>x.to)).toHaveLength(2);
    expect([...sharedDependencyRails([...group].reverse(),positions)]).toEqual([...rails]);
  });
  it('never bundles a partial fan, mixed state, running group, or skipped rank',()=>{
    expect(sharedDependencyRails(group.filter(e=>e.id!=='render-test'),positions).size).toBe(0);
    expect(sharedDependencyRails(group.map((e,i)=>i===0?{...e,state:'failed'}:e),positions).size).toBe(0);
    expect(sharedDependencyRails(group.map(e=>({...e,state:'running'})),positions).size).toBe(0);
    expect(sharedDependencyRails(group,new Map([...positions,['middle',{x:0,y:75}]] as const)).size).toBe(0);
  });
});
