import { describe, expect, it } from 'vitest';
import { crossingWindow, dependencyCurve } from '../src/components/run/workflow-edge-geometry';
import { localChannels } from '../src/components/run/workflow-readable-links';

type Point = [number,number];
type Cubic = [Point,Point,Point,Point];
function parse(path:string) {
  expect(path).not.toMatch(/[LHVQSTA]/i);
  expect(path).not.toMatch(/NaN|Infinity/);
  const values=(s:string)=>s.trim().split(/[ ,]+/).map(Number);
  const [m,...cs]=path.replace(/^M\s*/,'').split(' C ');
  let last=values(m!) as Point;
  return cs.map(c=>{
    const n=values(c), segment:Cubic=[last,[n[0]!,n[1]!],[n[2]!,n[3]!],[n[4]!,n[5]!]];
    expect(n).toHaveLength(6);last=segment[3];return segment;
  });
}
const pointAt = (c:Cubic,t:number):Point=>[0,1].map(i=>c[0][i]!*(1-t)**3+3*c[1][i]!*(1-t)**2*t+3*c[2][i]!*(1-t)*t*t+c[3][i]!*t**3) as Point;
describe('workflow dependency curves',()=>{
  it.each([[100,10,380,51],[500,0,50,200],[90,200,90,201],[-320,-60,80,-21]])(
    'uses a single cubic and true port tangents in an empty gutter', (x,y,tx,ty)=>{
      const curves=parse(dependencyCurve(x,y,tx,ty));
      expect(curves).toHaveLength(1);
      const [p,c1,c2,q]=curves[0]!;
      expect([p,q]).toEqual([[x,y],[tx,ty]]);
      expect(c1[0]).toBe(x);expect(c1[1]).toBeGreaterThan(y);
      expect(c2[0]).toBe(tx);expect(c2[1]).toBeLessThan(ty);
      expect(c1[1]).toBeLessThanOrEqual(c2[1]);
    });
  it.each([0,.01,.25,8,12,36,-.01,-12,240])('keeps narrow and normal bypasses smooth without overshoot: %f',delta=>{
    const curves=parse(dependencyCurve(100,20,100+2*delta,180,{x:100+delta,top:48,bottom:150}));
    let last:Point=[100,20];
    for(const c of curves){
      expect(c[0]).toEqual(last);expect(c[1][0]).toBe(c[0][0]);expect(c[2][0]).toBe(c[3][0]);
      for(let i=1;i<=32;i++){const p=pointAt(c,i/32);expect((p[0]-last[0])*Math.sign(delta)).toBeGreaterThanOrEqual(-1e-8);expect(p[1]).toBeGreaterThanOrEqual(last[1]);last=p;}
    }
    expect(last).toEqual([100+2*delta,180]);
  });
  it.each([0,20,300])('routes inverted or level ports around both card rectangles (%i)',targetY=>{
    const y=300,x=100,tx=300,lane={x:470,top:y,bottom:targetY};
    const curves=parse(dependencyCurve(x,y,tx,targetY,lane,130));
    expect(curves[0]![1][1]).toBeGreaterThan(y);
    expect(curves.at(-1)![2][1]).toBeLessThan(targetY);
    for(const c of curves)for(let i=1;i<64;i++){const p=pointAt(c,i/64);expect(p[1]>targetY && p[1]<y && p[0]<465).toBe(false);}
  });
  it('keeps a flat fork stable when a same-rank peer moves a fraction of a pixel',()=>{
    const nodes=new Map([['a',{x:151,y:0}],['l',{x:0,y:172}],['r',{x:302,y:172}],['end',{x:151,y:344}]]);
    const edges=[{id:'al',source:'a',target:'l'},{id:'ar',source:'a',target:'r'},{id:'le',source:'l',target:'end'}];
    for(const delta of [0,.01,.7,1,8,-1,-4]){
      nodes.set('r',{x:302+delta,y:172+delta});
      expect(localChannels(edges,nodes,266,124,null,258).size).toBe(0);
    }
  });
  it('uses the actual card-free corridor for a rank-skipping curve before and after dragging',()=>{
    const nodes=new Map([['a',{x:0,y:0}],['b',{x:0,y:172}],['c',{x:0,y:344}]]);
    const edges=[{id:'ac',source:'a',target:'c'}];
    for(const dx of [0,1,28,-16]){
      nodes.set('c',{x:dx,y:344});
      const lane=localChannels(edges,nodes,266,124,null,258).get('ac');
      expect(lane).toBeDefined();
      for(const c of parse(dependencyCurve(133,127,133+dx,341,lane)))for(let i=0;i<=64;i++){const [x,y]=pointAt(c,i/64);expect(x>0&&x<266&&y>=172&&y<=296).toBe(false);}
    }
  });
  it('keeps crossing paint away from shared ports',()=>{
    expect(crossingWindow(115,157)).toEqual({top:129,bottom:143});
    expect(crossingWindow(100,400,{top:117,bottom:383})).toEqual({top:126,bottom:374});
    expect(crossingWindow(101,100)).toBeUndefined();
  });
});
