import { useEffect, useId, useRef, useState, type RefObject } from 'react';

// Only the visible window owns ports. Each arrow has one source, one target,
// and the same record ID at both ends. A colored accent is not evidence.
export function RelayPort({ id, direction, end, y }: { id:string; direction:'dispatch'|'return'|'receipt'; end:'from'|'to'; y?:number }) {
  return <i aria-hidden="true" className="relay-port" data-relay-chan={direction} data-relay-id={id}
    data-relay-end={end} style={y === undefined ? undefined : {top:y+'%'}}/>;
}
type Wire = { id:string; kind:string; d:string; live:boolean };
export function RelayLinks({ root, signature }: {root:RefObject<HTMLDivElement>;signature:string}) {
  const svg = useRef<SVGSVGElement>(null);
  const [wires,setWires]=useState<Wire[]>([]);
  const uid='relay'+useId().replace(/[^a-zA-Z0-9_-]/g,'');
  useEffect(()=>{
    const board=root.current;
    if(!board) return;
    const ports=[...board.querySelectorAll<HTMLElement>('[data-relay-id]')];
    const ends=new Map(ports.filter(p=>p.dataset.relayEnd==='to').map(p=>[JSON.stringify([p.dataset.relayId,p.dataset.relayChan]),p]));
    const pairs=ports.filter(p=>p.dataset.relayEnd==='from').flatMap(a=>{
      const b=ends.get(JSON.stringify([a.dataset.relayId,a.dataset.relayChan]));
      return b?[{a,b}]:[];
    });
    let raf=0;
    const measure=()=>{
      raf=0;
      if(!svg.current) return;
      const matrix=svg.current.getScreenCTM();
      const next: Wire[]=[];
      if (matrix && matrix.a*matrix.d !== matrix.b*matrix.c && getComputedStyle(svg.current).display!=='none') {
        const inverse=matrix.inverse();
        const boxes=new Map<Element,DOMRect>();
        const box=(e:Element)=>{const old=boxes.get(e);if(old)return old;const b=e.getBoundingClientRect();boxes.set(e,b);return b;};
        const point=(el:Element)=>{
          const b=box(el);
          if(!b.width || !b.height)return;
          const rail=el.closest('.relay-wheel');
          if(rail){const v=box(rail);if(b.top<v.top||b.bottom>v.bottom)return;}
          return new DOMPoint(b.x+b.width/2,b.y+b.height/2).matrixTransform(inverse);
        };
        for(const {a,b} of pairs){
          const from=point(a), to=point(b);
          if(!from||!to||Math.abs(to.x-from.x)<12) continue;
          const m=(to.x-from.x)*.48;
          const xy=(x:number,y:number)=>Math.round(x*8)/8+' '+Math.round(y*8)/8;
          next.push({id:a.dataset.relayId!,kind:a.dataset.relayChan!,live:a.closest<HTMLElement>('[data-relay-live]')?.dataset.relayLive==='true',
            d:'M'+xy(from.x,from.y)+' C'+xy(from.x+m,from.y)+' '+xy(to.x-m,to.y)+' '+xy(to.x,to.y)});
        }
      }
      setWires(prev=>prev.length===next.length&&prev.every((v,i)=>v.id===next[i]!.id&&v.kind===next[i]!.kind&&v.d===next[i]!.d&&v.live===next[i]!.live)?prev:next);
    };
    const schedule=()=>{if(!raf)raf=requestAnimationFrame(measure);};
    const ro=new ResizeObserver(schedule);ro.observe(board);
    for(const e of board.querySelectorAll('.relay-hub,.relay-contact,.relay-wheel,.relay-focus,.relay-worker'))ro.observe(e);
    board.addEventListener('scroll',schedule,true);
    // CSS layout can also change when the focus/keyboard changes font size or density.
    board.addEventListener('transitionend',schedule,true);board.addEventListener('animationend',schedule,true);
    window.addEventListener('resize',schedule);measure();
    return ()=>{cancelAnimationFrame(raf);ro.disconnect();board.removeEventListener('scroll',schedule,true);
      board.removeEventListener('transitionend',schedule,true);board.removeEventListener('animationend',schedule,true);window.removeEventListener('resize',schedule);};
  },[root,signature]);
  return <svg ref={svg} className="relay-links" aria-hidden="true"><defs>
    {(['dispatch','return','receipt'] as const).map(kind=><marker id={uid+kind} key={kind} viewBox="0 0 8 8"
      refX="6" refY="4" markerWidth="6" markerHeight="6" orient="auto" markerUnits="userSpaceOnUse">
      <path d="M0 0 7 4 0 8Z" fill={kind==='dispatch'?'#5478b6':'#338273'}/></marker>)}</defs>
    {wires.map(w=><g key={w.kind+':'+w.id} data-relay-wire={w.kind} data-job={w.id} data-live={w.live||undefined}>
      <path className="relay-wire" d={w.d} markerEnd={'url(#'+uid+w.kind+')'}/>
      {w.live&&<path d={w.d} pathLength={100} className="relay-trace"/>}
    </g>)}</svg>;
}
