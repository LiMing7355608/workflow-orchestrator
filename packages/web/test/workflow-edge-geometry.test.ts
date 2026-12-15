import { describe, expect, it } from 'vitest';
import { bypassDependencyPath, crossingWindow, railY, focusedDependencyPath, focusedRails, forwardDependencyCurve as path, sharedDependencyRails } from '../src/components/run/workflow-edge-geometry';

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

describe('isolated fork and join rails', () => {
  const branches = Array.from({ length: 12 }, (_, i) => 'task' + i);
  const positions = new Map([['start', { x: 550, y: 0 }], ['end', { x: 550, y: 240 }]]);
  branches.forEach((id, i) => positions.set(id, { x: 100 * i, y: 120 }));
  const links = branches.flatMap(id => [
    { id: 'from-' + id, source: 'start', target: id, state: 'pending' },
    { id: 'to-' + id, source: id, target: 'end', state: 'pending' },
  ]);
  it('uses exactly two rails for twelve parallel tasks without dropping any task or stem', () => {
    const rails = sharedDependencyRails(links, positions);
    expect(rails.size).toBe(24);
    const pieces = [...rails.values()];
    expect(pieces.filter(r => r.span)).toHaveLength(2);
    expect(pieces.filter(r => r.from)).toHaveLength(13);
    expect(pieces.filter(r => r.to)).toHaveLength(13);
    expect([...sharedDependencyRails(links.slice().reverse(), positions)]).toEqual([...rails]);
  });
  it('does not conceal an active branch or turn a serial pair into a rail', () => {
    expect(sharedDependencyRails([links[0]!], positions).size).toBe(0);
    const mixed = sharedDependencyRails(links.map((e, i) => i === 0 ? { ...e, state: 'running' } : e), positions);
    expect([...mixed.keys()].every(id => id.startsWith('to-'))).toBe(true);
    expect(mixed.size).toBe(12);
  });
});


describe('stopped and mixed parallel branches', () => {
  const positions = new Map([['root', {x:300,y:0}], ['left',{x:0,y:160}], ['middle',{x:300,y:160}], ['right',{x:600,y:160}]]);
  const edges = ['left','middle','right'].map(target => ({id:target,source:'root',target,state:'failed'}));

  it('draws a stopped three-way split as one stem with three arrows in structural view', () => {
    const rails = [...sharedDependencyRails(edges,positions,true).values()];
    expect(rails.filter(r=>r.from)).toHaveLength(1);
    expect(rails.filter(r=>r.span).map(r=>r.span)).toEqual([[-300,300]]);
    expect(rails.filter(r=>r.to)).toHaveLength(3);
    expect(sharedDependencyRails(edges,positions,false).size).toBe(0);
    expect(sharedDependencyRails(edges.map((e,i)=>i===1 ? {...e,state:'running'} : e),positions,true).size).toBe(0);
  });

  it('places the crossbar below the tallest sibling and clear of the receiving handle', () => {
    expect(railY(157)).toBe(136);
  });

  it('clips crossing paint away from both ports, protecting mixed and virtualised fans', () => {
    expect(crossingWindow(115,157)).toEqual({top:129,bottom:143});
    expect(crossingWindow(100,400,{top:117,bottom:383})).toEqual({top:126,bottom:374});
    expect(crossingWindow(100,100)).toBeUndefined();
    expect(crossingWindow(101,100)).toBeUndefined();
  });
});

describe('selected dependency routes', () => {
  it('removes both zero-width elbows on a straight bypass', () => {
    expect(bypassDependencyPath(50,0,50,400,{x:50,top:17,bottom:383})).toBe('M50,0 V400');
  });
  it.each([0.01,0.25,1,5,8,12,17,36,-0.01,-0.25,-5,-12,-48])('never backtracks across a narrow offset %s', dx => {
    const path=bypassDependencyPath(100,20,100+2*dx,180,{x:100+dx,top:37,bottom:163});
    const coords=[...path.matchAll(/([MVHQ])([^MVHQ]+)/g)];
    let x=100,y=20;
    for (const [,op,points] of coords) {
      const nums=points!.trim().split(/[, ]+/).map(Number);
      const next=(nx:number,ny:number)=>{
        expect((nx-x)*Math.sign(dx)).toBeGreaterThanOrEqual(0);
        expect(ny).toBeGreaterThanOrEqual(y);
        x=nx; y=ny;
      };
      if(op==='H') next(nums[0]!,y);
      if(op==='V') next(x,nums[0]!);
      if(op==='Q') { next(nums[0]!,nums[1]!); next(nums[2]!,nums[3]!); }
    }
    expect([x,y]).toEqual([100+2*dx,180]);
  });
  it('shares a focused departure without absorbing a cross-rank lane or unrelated links', () => {
    const positions=new Map([['focus',{x:151,y:0}],['peer',{x:453,y:0}],['left',{x:0,y:148}],['right',{x:302,y:148}],['later',{x:151,y:296}]]);
    const edges=[
      {id:'a',source:'focus',target:'left'}, {id:'b',source:'focus',target:'right'},
      {id:'c',source:'focus',target:'later',detour:{x:151}}, {id:'d',source:'peer',target:'right'},
    ];
    const rails=focusedRails(edges,'focus',positions);
    expect([...rails.keys()]).toEqual(['a','b']);
    expect([...rails.values()].filter(r=>r.from)).toHaveLength(1);
    expect([...rails.values()].filter(r=>r.to)).toHaveLength(2);
    expect([...rails.values()].filter(r=>r.span)).toHaveLength(1);
  });
});

it('keeps a selected adjacent link on a straight shoulder, not a diagonal arc', () => {
  expect(focusedDependencyPath(170,30,970,78)).toBe('M170,30 V45 Q170,54 179,54 H961 Q970,54 970,63 V78');
  expect(focusedDependencyPath(170,30,170,78)).toBe('M170,30 V78');
  expect(focusedDependencyPath(170,30,970,15)).toBeUndefined();
});

it('bundles equally painted structure edges only, without changing their statuses', () => {
  const pos = new Map([['a',{x:170,y:0}],['b',{x:0,y:148}],['c',{x:340,y:148}]]);
  const links = [
    {id:'b',source:'a',target:'b',state:'passed'},
    {id:'c',source:'a',target:'c',state:'waiting'},
  ];
  expect(sharedDependencyRails(links,pos,true).size).toBe(2);
  expect(sharedDependencyRails(links,pos,false).size).toBe(0);
  expect(links.map(e=>e.state)).toEqual(['passed','waiting']);
  expect(sharedDependencyRails([...links,{id:'x',source:'a',target:'unknown',state:'pending'}],pos,true).size).toBe(0);
});
