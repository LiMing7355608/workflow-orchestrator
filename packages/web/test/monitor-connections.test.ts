import { describe, expect, it } from 'vitest';
import { activeMonitorLink, monitorPortPairs, monitorRoutePath, visiblePort, repaintMonitorGeometry } from '../src/components/monitor/MonitorConnections';

describe('monitor route geometry', () => {
  it('clips each anchor against both the job viewport and its enclosing Agent list', () => {
    const rect = (top: number, bottom: number, left = 0, right = 80) =>
      ({ top, bottom, left, right, width: right - left, height: bottom - top }) as DOMRect;
    const outer = { parentElement: null };
    const inner = { parentElement: { closest: () => outer } };
    let folded = false;
    const port = { closest: (selector: string) => selector.includes('disclosure') ? (folded ? inner : null) : inner } as unknown as HTMLElement;
    const bounds = (el: Element) => el === inner ? rect(40, 150) : rect(0, 100);
    expect(visiblePort(port, rect(60, 66), bounds)).toBe(true);
    expect(visiblePort(port, rect(39, 45), bounds)).toBe(false);
    expect(visiblePort(port, rect(96, 102), bounds)).toBe(false);
    expect(visiblePort(port, rect(60, 66, 77, 83), bounds)).toBe(false);
    folded = true;
    expect(visiblePort(port, rect(60, 66), bounds)).toBe(false);
  });
  it('connects same-row ports without a bend or endpoint drift', () => {
    expect(monitorRoutePath(20, 30, 70, 30)).toBe('M20 30 C37 30 53 30 70 30');
  });

  it.each([186, -186])('keeps forward handles even across a tall offset (%s)', (y) => {
    const d = monitorRoutePath(20.12, 30, 39.99, y);
    const [x, startY, handle1, tangentA, handle2, tangentB, end, endY] =
      d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    expect([x, startY, end, endY]).toEqual([20, 30, 40, y]);
    expect(tangentA).toBe(startY);
    expect(tangentB).toBe(endY);
    expect(handle1).toBeGreaterThan(x!);
    expect(handle2).toBeGreaterThanOrEqual(handle1!);
    expect(end).toBeGreaterThan(handle2!);
  });
});

it('merges hidden tasks only when their real endpoints match and never invents links for filtered rows', () => {
  const port = (element: string, grouped: boolean, ...ids: string[]) => ({ element, grouped, ids });
  const a = port('a', false, 'a'), rest = port('left-more', true, 'b', 'c', 'd', 'filtered');
  const centerA = port('A', false, 'a'), centerB = port('B', false, 'b'), centerMore = port('right-more', true, 'c', 'd');
  expect(monitorPortPairs([a, rest], [centerA, centerB, centerMore]).map(({ start, end, members }) =>
    [start.element, end.element, members])).toEqual([
    ['a', 'A', ['a']], ['left-more', 'B', ['b']], ['left-more', 'right-more', ['c', 'd']],
  ]);
  expect(monitorPortPairs([port('expanded', false, 'c')], [port('C', false, 'c')])[0]?.members).toEqual(['c']);
});

it('animates one real running route; selection never borrows activity from elsewhere', () => {
  const paths = [{id:'finished',agent:'a',state:'completed'}, {id:'first',agent:'b',state:'running'},
    {id:'second',agent:'c',state:'running'}] as const;
  expect(activeMonitorLink(paths)).toBe('first');
  expect(activeMonitorLink(paths, undefined, 'c')).toBe('second');
  expect(activeMonitorLink(paths, 'finished')).toBeUndefined();
  expect(activeMonitorLink(paths, undefined, 'a')).toBeUndefined();
  expect(activeMonitorLink(paths, 'second', 'b')).toBe('second');
  expect(activeMonitorLink([...paths, {id:'latest', agent:'b', state:'running', current:true}])).toBe('latest');
});

it('repaints every existing visible path immediately and hides stale geometry without inventing groups', () => {
  const attrs = (initial: Record<string,string>) => {
    const values = new Map(Object.entries(initial));
    return { getAttribute: (key: string) => values.get(key) ?? null, hasAttribute: (key: string) => values.has(key),
      setAttribute: (key: string, value: string) => { values.set(key, value); }, removeAttribute: (key: string) => { values.delete(key); } };
  };
  const group = (id: string) => {
    const shapes = [attrs({d:'old'}), attrs({d:'old'}), attrs({d:'old'})];
    return { ...attrs({'data-link':id}), dataset:{link:id}, querySelectorAll:() => shapes, shapes };
  };
  const a=group('task:a'), b=group('task:b');
  const svg = { querySelectorAll: () => [a,b] } as unknown as SVGSVGElement;
  const path = 'M10 20 C30 20 40 50 60 50';
  repaintMonitorGeometry(svg,[{id:'task:b',path},{id:'task:c',path}]);
  expect(a.getAttribute('visibility')).toBe('hidden');
  expect(b.shapes.map(p=>p.getAttribute('d'))).toEqual([path,path,path]);
  expect(b.hasAttribute('visibility')).toBe(false);
  repaintMonitorGeometry(svg,[{id:'task:a',path}]);
  expect(a.hasAttribute('visibility')).toBe(false);
  expect(a.shapes.map(p=>p.getAttribute('d'))).toEqual([path,path,path]);
  expect(b.getAttribute('visibility')).toBe('hidden');
});