import { expect, it } from 'vitest';
import { localChannels, shortcutIds } from '../src/components/run/workflow-readable-links';

const edge = (source: string, target: string) => ({id: source+'>'+target, source, target});

it('folds a transitive shortcut, not an unrelated prerequisite or the real fork', () => {
  const nodes = ['A','B','C','X','Y'];
  const edges = [edge('A','B'),edge('B','C'),edge('A','C'),edge('X','C'),edge('X','Y')];
  expect([...shortcutIds(nodes,edges)]).toEqual(['A>C']);
  expect(edges).toHaveLength(5);
});

it('falls back to exact links for unknown endpoints and cycles', () => {
  expect(shortcutIds(['A','B'], [edge('A','B'),edge('B','C')]).size).toBe(0);
  expect(shortcutIds(['A','B','C'], [edge('A','B'),edge('A','C'),edge('B','C'),edge('C','A')]).size).toBe(0);
});

it('preserves all node-pair reachability across every forward DAG on five vertices', () => {
  const nodes=['A','B','C','D','E'];
  const candidates=nodes.flatMap((a,i)=>nodes.slice(i+1).map(b=>edge(a,b)));
  function signature(edges:typeof candidates) {
    return nodes.map(id=>{
      const seen=new Set<string>(), todo=[id];
      for(let i=0;i<todo.length;i++) for(const e of edges) if(e.source===todo[i] && !seen.has(e.target)) {
        seen.add(e.target);todo.push(e.target);
      }
      return [...seen].sort().join('');
    }).join('|');
  }
  for(let mask=0;mask<(1<<candidates.length);mask++) {
    const raw=candidates.filter((_,i)=>(mask&(1<<i))!==0);
    const folded=shortcutIds(nodes,raw);
    expect(signature(raw.filter(e=>!folded.has(e.id)))).toBe(signature(raw));
  }
});

it('uses only intervening obstacles to select the nearest bypass, not the graph exterior', () => {
  const pos=new Map([
    ['A',{x:0,y:0}], ['peer',{x:400,y:0}],
    ['B',{x:0,y:240}], ['far',{x:3200,y:240}], ['C',{x:0,y:380}],
  ]);
  const channels=localChannels([edge('A','C'),edge('A','B')],pos,200,92,'peer',218);
  expect(channels.has('A>B')).toBe(false);
  const ch=channels.get('A>C')!;
  expect(ch.top).toBeGreaterThan(218);
  expect(ch.bottom).toBeLessThan(380);
  expect(ch.x===-20 || ch.x===220).toBe(true);
});

it('retains a clear middle corridor between branches', () => {
  const pos=new Map([['A',{x:80,y:0}],['B',{x:-80,y:150}],['C',{x:240,y:150}],['D',{x:80,y:300}]]);
  const ch=localChannels([edge('A','D')],pos,120,92,null,218).get('A>D');
  expect(ch?.x).toBe(140);
});

it.each([[266,100],[234,65]])('uses the actual 36px branch gutter at width %i without crossing a card', (width, height) => {
  const center=(width+36)/2;
  const pos=new Map([
    ['start',{x:center,y:0}], ['left',{x:0,y:height+48}], ['right',{x:width+36,y:height+48}],
    ['end',{x:center,y:height+48+232+48}],
  ]);
  const route=localChannels([edge('start','end')],pos,width,height,'left',232).get('start>end')!;
  expect(route.x).toBe(width+18);
  expect(route.top).toBeGreaterThan(height);
  expect(route.bottom).toBeGreaterThan(height+48+232);
  pos.set('obstacle',{x:center,y:height+48+232+20});
  const blocked=localChannels([edge('start','end')],pos,width,height,'left',232).get('start>end')!;
  expect(blocked.x < 0 || blocked.x > width*2+36).toBe(true);
});

// At the join, a long-range input from the UI branch is not optional. Its
// vertical distance can vary as cards are dragged, but no alternate graph
// path exists. In contrast, start→merge is a real declared shortcut.
it('keeps a rank-skipping prerequisite necessary and a declared shortcut supplementary even if routes swap', () => {
  const ids=['start','api','ui','data','merge'];
  const edges=[edge('start','api'),edge('start','ui'),edge('api','data'),edge('data','merge'),edge('ui','merge'),edge('start','merge')];
  const positions=new Map([['start',{x:150,y:0}],['api',{x:0,y:172}],['ui',{x:300,y:172}],['data',{x:150,y:344}],['merge',{x:150,y:516}]]);
  const initial=localChannels(edges,positions,266,124,null,258);
  expect(initial.has('ui>merge')).toBe(true);
  const classified=shortcutIds(ids,edges);
  expect([...classified]).toEqual(['start>merge']);
  positions.set('ui',{x:620,y:360}); // same rank as the final approach
  positions.set('api',{x:-180,y:350}); // actual card movement changes corridors
  const moved=localChannels(edges,positions,266,124,null,258);
  expect(moved.has('ui>merge')).toBe(false);
  expect([...shortcutIds(ids,edges)]).toEqual([...classified]);
  expect(classified.has('ui>merge')).toBe(false);
});
