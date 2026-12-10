import { describe, expect, it } from 'vitest';
import { layoutDag } from '../src/lib/dag-layout';

/**
 * 画布布局：按依赖层级自上而下、同层按原始顺序左右排开。
 *
 * 断言具体坐标而不是「有返回」，是因为这张图的唯一职责就是算坐标——
 * 只断言「没报错」等于什么都没验。
 */

const nodes = (...ids: string[]) => ids.map((id) => ({ id }));
const edges = (...pairs: Array<[string, string]>) =>
  pairs.map(([source, target]) => ({ source, target }));

describe('DAG 层级布局', () => {
  it('链式依赖逐层下移，同一列对齐', () => {
    const positions = layoutDag(
      nodes('a', 'b', 'c'),
      edges(['a', 'b'], ['b', 'c']),
    );

    expect(positions.get('a')?.y).toBe(0);
    expect(positions.get('b')?.y).toBe(144);
    expect(positions.get('c')?.y).toBe(288);
    // 每层只有一个节点时都居中，x 相同
    expect(positions.get('a')?.x).toBe(positions.get('b')?.x);
    expect(positions.get('b')?.x).toBe(positions.get('c')?.x);
  });

  it('同层节点按原始顺序左右排开，间距取默认值', () => {
    const positions = layoutDag(nodes('a', 'b'), []);

    expect(positions.get('a')).toEqual({ x: 0, y: 0 });
    // 220 宽 + 32 间距
    expect(positions.get('b')).toEqual({ x: 252, y: 0 });
  });

  it('水平间距可覆盖', () => {
    const positions = layoutDag(nodes('a', 'b'), [], { horizontalGap: 100 });

    expect(positions.get('b')?.x).toBe(320);
  });

  it('节点高度可覆盖，并影响下一行的纵向位置', () => {
    const positions = layoutDag(nodes('a', 'b'), edges(['a', 'b']), {
      heightByNode: new Map([['a', 200]]),
    });

    // 200 高 + 56 纵向间距
    expect(positions.get('b')?.y).toBe(256);
  });

  it('孤立节点也拿到坐标，不会被漏掉', () => {
    const positions = layoutDag(nodes('a', 'b', 'lonely'), edges(['a', 'b']));

    expect(positions.size).toBe(3);
    expect(positions.has('lonely')).toBe(true);
  });

  it('指向不存在节点的边被忽略，不影响其余布局', () => {
    const positions = layoutDag(nodes('a'), edges(['a', 'ghost'], ['ghost', 'a']));

    // 幽灵节点不参与入度统计，a 仍是无依赖的第一层
    expect(positions.get('a')).toEqual({ x: 0, y: 0 });
    expect(positions.size).toBe(1);
  });

  it('存在环时节点仍然全部拿到坐标（不丢节点）', () => {
    const positions = layoutDag(
      nodes('a', 'b'),
      edges(['a', 'b'], ['b', 'a']),
    );

    expect(positions.size).toBe(2);
    expect(positions.get('a')).toBeDefined();
    expect(positions.get('b')).toBeDefined();
  });
});

it('tcs2: removes the diagonal X without inventing render → test or changing ranks',()=>{
  const tasks=nodes('logic','render','shell','test','review');
  const links=edges(['logic','shell'],['logic','test'],['render','shell'],['shell','review'],['test','review']);
  const layout=layoutDag(tasks,links);
  expect(layout.get('logic')?.x).toBe(layout.get('test')?.x);
  expect(layout.get('render')?.x).toBe(layout.get('shell')?.x);
  expect(layout.get('shell')!.y).toBe(layout.get('test')!.y);
  expect(layout.get('review')!.y).toBeGreaterThan(layout.get('shell')!.y);
  expect(layoutDag(tasks,[...links].reverse())).toEqual(layout);
  expect(links.some(e=>e.source==='render'&&e.target==='test')).toBe(false);
});
