import type { RelayJob, ReturnEvidence } from '../monitor/relay-model';
import { leadJob } from '../monitor/relay-model';

export interface GalaxyRect { x: number; y: number; w: number; h: number }
export interface GalaxyLayout {
  mode: 'orbit' | 'list'; sideArchive: boolean; width: number; height: number;
  cardWidth: number; hubWidth: number; hub: GalaxyRect; seats: GalaxyRect[];
  archive?: GalaxyRect; rx: number; ry: number;
}
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const galaxyPageSize = 6;

// Keep the right hand spoke clear for the archive. The outer ring holds real
// people only, and a large roster is paged rather than made into unreadable dots.
const angles: Record<number, number[]> = {
  0: [], 1: [180], 2: [-90, 90], 3: [-90, 30, 150], 4: [-135, -45, 45, 135],
  5: [-90, -30, 30, 90, 180], 6: [-90, -30, 30, 90, 150, 210],
};
export function rectsOverlap(a: GalaxyRect, b: GalaxyRect, clearance = 0) {
  return Math.abs(a.x - b.x) < (a.w + b.w) / 2 + clearance &&
    Math.abs(a.y - b.y) < (a.h + b.h) / 2 + clearance;
}
/** Slab test for a finite spoke against another label's bounds. */
export function spokeIntersects(a:GalaxyRect,b:GalaxyRect,block:GalaxyRect,clearance=4) {
  let lo=0,hi=1;
  for(const axis of ['x','y'] as const){
    const half=(axis==='x'?block.w:block.h)/2+clearance,d=b[axis]-a[axis];
    const min=block[axis]-half,max=block[axis]+half;
    if(Math.abs(d)<1e-7){if(a[axis]<min||a[axis]>max)return false;continue;}
    const p=(min-a[axis])/d,q=(max-a[axis])/d;
    lo=Math.max(lo,Math.min(p,q));hi=Math.min(hi,Math.max(p,q));if(lo>hi)return false;
  }
  return true;
}
export function buildGalaxyLayout(width: number, heights: readonly number[], hubHeight?: number, archiveHeight = 150): GalaxyLayout {
  const sideArchive = width >= 885;
  const ringWidth = width - (sideArchive ? 184 : 0);
  const cardWidth = Math.floor(clamp(ringWidth * .245, 164, 224));
  const hubWidth = Math.floor(clamp(ringWidth * .235, 174, 210));
  const hubH = Math.max(hubWidth, hubHeight ?? hubWidth);
  const fallback = { mode: 'list' as const, sideArchive: false, width, height: 0,
    cardWidth, hubWidth, hub: {x:0,y:0,w:hubWidth,h:hubH}, seats: [], rx:0,ry:0 };
  if (ringWidth < 640 || heights.length > galaxyPageSize) return fallback;
  const a = angles[heights.length]!;
  const rx = ringWidth/2 - cardWidth/2 - 18;
  // One/two participants do not need the full six-seat circumference.
  let ry = heights.length <= 1 ? 0 : 100;
  const toRadians = (d: number) => d * Math.PI / 180;
  const seatRects = () => a.map((d,i) => ({
    x: ringWidth/2+Math.cos(toRadians(d))*rx, y: Math.sin(toRadians(d))*ry, w:cardWidth, h:Math.max(45,heights[i]??103),
  }));
  let seats = seatRects();
  const origin = { x:ringWidth/2, y:0, w:hubWidth, h:hubH };
  const intersects = () => {
    const archive=sideArchive?{x:width-90,y:0,w:156,h:archiveHeight}:undefined;
    const all=archive?[...seats,archive]:seats;
    return all.some((seat,i)=>rectsOverlap(seat,origin,14)||
      all.slice(i+1).some(other=>rectsOverlap(seat,other,14))||
      all.some((other,j)=>j!==i&&spokeIntersects(origin,seat,other)));
  };
  // The measured intrinsic content height is honored; there is never
  // overlap merely because a role or an opaque model ID wraps.
  for(let i=0;intersects() && i<96;i++){ry+=4;seats=seatRects();}
  if(intersects()) return fallback;
  const extents = Math.max(hubH/2, ...seats.map(s=>Math.abs(s.y)+s.h/2), sideArchive ? archiveHeight/2:0);
  const height = Math.ceil(2*extents + 24);
  const y = height/2;
  return {mode:'orbit',sideArchive,width,height,cardWidth,hubWidth,
    hub:{...origin,y},seats:seats.map(s=>({...s,y:s.y+y})),
    archive:sideArchive?{x:width-90,y,w:156,h:archiveHeight}:undefined,rx,ry:Math.max(66,ry)};
}

function edge(rect: GalaxyRect, ux: number, uy: number, ellipse: boolean) {
  const d = ellipse ? 1 / Math.sqrt((ux/(rect.w/2))**2 + (uy/(rect.h/2))**2)
    : Math.min(Math.abs(ux)>1e-6?rect.w/2/Math.abs(ux):Infinity, Math.abs(uy)>1e-6?rect.h/2/Math.abs(uy):Infinity);
  return {x:rect.x+ux*d,y:rect.y+uy*d};
}
/** One true radial segment per seat, without a marker or crossing lanes.
 * Inset into the opaque member surface by 3px so its 2px compositor float
 * never disconnects the visibly attached end. */
export function galaxyPath(hub: GalaxyRect, other: GalaxyRect, direction: 'dispatch'|'return') {
  const dx=other.x-hub.x,dy=other.y-hub.y,dist=Math.hypot(dx,dy)||1;
  const ux=dx/dist,uy=dy/dist,a=edge(hub,ux,uy,true),b=edge(other,-ux,-uy,false);
  const p={x:a.x-ux,y:a.y-uy},q={x:b.x+ux*3,y:b.y+uy*3};
  const fmt=(x:number,y:number)=>x.toFixed(2)+' '+y.toFixed(2);
  return direction==='dispatch'?'M'+fmt(p.x,p.y)+' L'+fmt(q.x,q.y):'M'+fmt(q.x,q.y)+' L'+fmt(p.x,p.y);
}
export interface GalaxyLink { id: string; direction: 'dispatch'|'return'; returned?: ReturnEvidence; active:boolean; job:RelayJob }
export function memberLinks(jobs: readonly RelayJob[], selected?: RelayJob, live = true): GalaxyLink[] {
  const active = jobs.filter(j=>j.state==='running' && j.evidence.sent);
  const lead = selected && jobs.includes(selected) ? selected : leadJob(jobs);
  // Include every simultaneously observed call; a historic receipt can be
  // inspected without conflating it with today's queued or active turn.
  const targets = [...new Map([...active,...(lead?[lead]:[])].map(j=>[j.id,j])).values()];
  const lastReceipt=jobs.filter(j=>j.evidence.sent&&j.evidence.returned).reduce<RelayJob|undefined>((best,j)=>
    !best||(j.evidence.at??'')>(best.evidence.at??'')?j:best,undefined);
  if(lastReceipt&&!targets.some(j=>j.evidence.returned))targets.push(lastReceipt);
  return targets.flatMap<GalaxyLink>(job=>{
    if(!job.evidence.sent)return [];
    const output:GalaxyLink[]=[{id:job.id,direction:'dispatch',active:live&&job.state==='running',job}];
    if(job.evidence.returned)output.push({id:job.id,direction:'return',returned:job.evidence.returned,
      active:live&&job.state==='running'&&job.evidence.returned==='progress',job});
    return output;
  });
}

/** A single visible lane represents the most recent active evidence. A role
 * with several confirmed calls still uses one physical spoke; the real count
 * and detailed receipts remain available. Idle topology is explicitly neutral. */
export function memberConnection(jobs:readonly RelayJob[], selected?:RelayJob, live=true) {
  const links=memberLinks(jobs,selected,live);
  const latest=(a:GalaxyLink[])=>a.reduce<GalaxyLink|undefined>((v,x)=>!v||(x.job.evidence.at??'')>(v.job.evidence.at??'')?x:v,undefined);
  const evidence=latest(links.filter(l=>l.active&&l.direction==='return'))??
    latest(links.filter(l=>l.active&&l.direction==='dispatch'))??
    latest(links.filter(l=>l.direction==='return'))??latest(links);
  return {id:evidence?.id,direction:evidence?.direction,returned:evidence?.returned,active:Boolean(evidence?.active),
    kind:evidence?.direction==='return'?evidence.returned!:evidence?'dispatch':'idle'};
}