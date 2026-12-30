import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import './monitor-wheel-cycle.css';

export type WheelFocus = { agent?: string; flow?: string };
type Side = 'agent' | 'flow';
const usePositionEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const listSelector = '[data-wheel-list]';
const seatSelector = '[data-wheel-seat]';
const disclosureSelector = '.monitor-agent-jobs,select,[role=combobox],input,textarea,[contenteditable=true]';
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

function centerOf(list: HTMLElement, row: HTMLElement) {
  let top = row.offsetTop;
  let parent = row.offsetParent as HTMLElement | null;
  while (parent && parent !== list) {
    top += parent.offsetTop;
    parent = parent.offsetParent as HTMLElement | null;
  }
  return top + row.offsetHeight / 2;
}

export function wheelPose(delta: number, viewport: number) {
  const depth = Math.min(1, Math.abs(delta) / Math.max(1, viewport * .5));
  // Only a very subtle size difference for the live Agent reel. Task seats
  // stay at native size so true sequence nodes share one exact vertical axis.
  const curvature = .45 * depth + .55 * depth * depth;
  return {
    scale: 1 - .03 * curvature,
    opacity: 1,
  };
}
export function wheelEase(progress: number) {
  const t = clamp(progress, 0, 1);
  return 1 - (1 - t) ** 3;
}
export function wheelSnapDuration(distance: number, viewport: number) {
  return clamp(160 + Math.sqrt(Math.max(0, distance) / Math.max(1, viewport)) * 105, 160, 310);
}
/** Keep finite lists flush at their real ends rather than creating empty
 * half-viewports. Move the focal point continuously to the first/last seat
 * near the boundary, and keep it centered through the long-list interior. */
export function wheelAnchor(scroll: number, viewport: number, max: number, first: number, last: number) {
  const middle = viewport / 2;
  if(max <= 0 || last <= first) return clamp(middle,first,last);
  const top=clamp(scroll,0,max), edge=Math.min(viewport*.48,max/2);
  const smooth=(distance:number)=>{const t=clamp(1-distance/Math.max(1e-6,edge),0,1);return t*t*(3-2*t);};
  // Oversized or unusually asymmetric seats can span the viewport. Use a
  // monotone mapping even there, so the inverse and selection never reverse.
  if(first>middle||last<max+middle||edge<=0)return first+(last-first)*top/max;
  return top+middle+(first-middle)*smooth(top)+(last-max-middle)*smooth(max-top);
}
export function wheelScrollForAnchor(center:number,viewport:number,max:number,first:number,last:number){
  if(max<=0||center<=first)return 0;
  if(center>=last)return max;
  let low=0,high=max;
  // This is evaluated only when a real selection/resize changes, not on
  // the motion frames. The same mapping drives manual focus and snapping.
  for(let i=0;i<22;i++){
    const mid=(low+high)/2;
    if(wheelAnchor(mid,viewport,max,first,last)<center)low=mid;else high=mid;
  }
  return (low+high)/2;
}
/** Signed shortest arc around the unique real seats. The seam is outside
 * the viewport when a full circumference is long enough. */
export function wheelCycleDelta(distance:number,period:number) {
  return period>0?((distance+period/2)%period+period)%period-period/2:distance;
}
export function wheelCycleTarget(center:number,current:number,period:number) {
  return current+wheelCycleDelta(center-current,period);
}
export function wheelCanCycle(period:number,viewport:number,maxSeat:number,count:number) {
  return count>=3&&viewport>0&&maxSeat>0&&period>=viewport+maxSeat+12;
}
export function wheelCycleIndex(index:number,delta:number,count:number) {
  return count>0?((index+delta)%count+count)%count:0;
}
/** Critically damped pixel motion for discrete wheel notches and bounded
 * release inertia. No overshoot when a fresh input reverses direction. */
export function wheelSpring(position: number, target: number, velocity: number, seconds: number) {
  const dt = clamp(seconds, .001, .05), omega = 24;
  const offset = position-target, b=velocity+omega*offset, decay=Math.exp(-omega*dt);
  const next = target+(offset+b*dt)*decay;
  const speed=(velocity-omega*b*dt)*decay;
  if ((target-position)*(target-next)<0 || (Math.abs(next-target)<.75&&Math.abs(speed)<20)) return {position:target,velocity:0,done:true};
  return {position:clamp(next,Math.min(position,target),Math.max(position,target)),velocity:speed,done:false};
}

type Seat = { element: HTMLElement; id: string; center: number; height: number; pose?: string; offstage?:boolean };
type Glide = { started: number; duration: number; from: number; to: number; pivotFrom: number; pivotTo: number };
type Reel = {
  list: HTMLElement; side: Side; seats: Seat[]; byId: Map<string,Seat>;
  viewport: number; max: number; pivot: number; lastTop: number;
  selected?: HTMLElement; glide?: Glide; moving: boolean; focalY?: string;
  cyclic:boolean;period:number;logical:number;published?:string;
};
type Manual = {
  reel: Reel; from: number; offset: number; mode: 'native'|'spring'|'drag';
  precise?:number; held: boolean; lastInput: number; frameAt: number; target?: number; velocity: number;
};
type Drag = { reel: Reel; pointer: number; y: number; top: number; lastY: number; at: number; velocity: number; active: boolean };
const position=(reel:Reel)=>reel.cyclic?reel.logical:reel.list.scrollTop;
const limited=(reel:Reel,value:number)=>reel.cyclic?value:clamp(value,0,reel.max);
const anchorDelta=(reel:Reel,center:number,pivot:number)=>reel.cyclic?wheelCycleDelta(center-pivot,reel.period):center-pivot;

function anchor(reel:Reel,scroll:number){
  if(reel.cyclic)return scroll+reel.viewport/2;
  const first=reel.seats[0],last=reel.seats.at(-1);
  return first&&last?wheelAnchor(scroll,reel.viewport,reel.max,first.center,last.center):scroll+reel.viewport/2;
}
function nearest(reel: Reel, scroll = position(reel)) {
  // Real physical boundaries always resolve to the real endpoint, never
  // the third card in a viewport or a synthetic spacer.
  if(!reel.cyclic&&reel.max>1&&scroll<=1)return reel.seats[0];
  if(!reel.cyclic&&reel.max>1&&scroll>=reel.max-1)return reel.seats.at(-1);
  const middle = anchor(reel,scroll);
  let best: Seat | undefined, distance = Infinity;
  for (const seat of reel.seats) {
    const d = Math.abs(anchorDelta(reel,seat.center,middle));
    if (d < distance) { distance = d; best = seat; }
  }
  return best;
}

/** Two linked pickers with exactly one physical input authority. Finite
 * short lists retain native motion; a true ring consumes real pixel input
 * on its unbounded coordinate. Each painted frame still measures real ports. */
export function useFloatingWheels(root: RefObject<HTMLDivElement>, enabled: boolean, focus: WheelFocus,
  following: boolean, onPick: (side: Side, id: string) => void, onManual: () => void) {
  const props = useRef({ focus, following, onPick, onManual });
  props.current = { focus, following, onPick, onManual };
  const sync = useRef<() => void>();
  usePositionEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let disconnect: (() => void) | undefined;
    const connect = () => {
      const host = root.current as HTMLDivElement;
      if (disposed || !host) return;
      const reels = new Map<HTMLElement,Reel>();
      const observed = new Set<Element>();
      let manual: Manual | undefined, drag: Drag | undefined, touchDrag:Drag|undefined;
      let scrollbarPointer: number | undefined, suppressClickUntil = 0;
      let pending: {side:Side;id:string} | undefined;
      let wasFollowing=props.current.following;
      let frame = 0, fallback = 0, finish = 0;
      let layoutDirty = true, needsTargets = true, first = true;
      let geometryDirty = true;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
      const preferInstant = () => reduced.matches || document.hidden;
      const preferred = (reel: Reel) => props.current.focus[reel.side];

      function refreshLayout() {
        if (!layoutDirty) return;
        layoutDirty = false; geometryDirty = true;
        const lists = [...host.querySelectorAll<HTMLElement>(listSelector)], nextObserved = new Set<Element>();
        for (const old of reels.keys()) if (!lists.includes(old)) {
          if (manual?.reel.list === old) manual = undefined;
          reels.delete(old);
        }
        // The finite layout is cached. Reads precede writes on each motion
        // frame; resizing/data changes are the only reason to read seats.
        for (const list of lists) {
          const elements=[...list.querySelectorAll<HTMLElement>(seatSelector)];
          const old = reels.get(list), oldSeats = new Map(old?.seats.map(s => [s.element,s]));
          const viewport = list.clientHeight;
          const oldPosition=old?position(old):list.scrollTop;
          const oldNearest=old?nearest(old,oldPosition):undefined;
          const priorDelta=oldNearest&&old?anchorDelta(old,oldNearest.center,anchor(old,oldPosition)):0;
          const seats = elements.map(element => {
            const id = element.dataset.wheelSeat ?? '';
            nextObserved.add(element);
            return {element,id,center:centerOf(list,element),height:element.offsetHeight,pose:oldSeats.get(element)?.pose,offstage:oldSeats.get(element)?.offstage};
          });
          nextObserved.add(list);
          const firstSeat=seats[0],lastSeat=seats.at(-1);
          const listStyle=getComputedStyle(list);
          const track=elements[0]?.parentElement??list;
          const gap=Number.parseFloat(getComputedStyle(track).rowGap)||0;
          const period=firstSeat&&lastSeat?lastSeat.center+lastSeat.height/2-(firstSeat.center-firstSeat.height/2)+gap:0;
          // Transformed rows can enlarge CSS scrollHeight. Use their real
          // intrinsic last edge, not compositor geometry, to size finite mode.
          const contentEnd=lastSeat?lastSeat.center+lastSeat.height/2+(Number.parseFloat(listStyle.paddingBottom)||0):list.scrollHeight;
          const max=Math.max(0,Math.ceil(contentEnd-viewport));
          const maxSeat=Math.max(0,...seats.map(s=>s.height));
          const cyclic=wheelCanCycle(period,viewport,maxSeat,seats.length)||
            Boolean(old?.cyclic&&seats.length>=3&&period>=viewport+maxSeat+4);
          const reel: Reel = old ?? {list,side:list.dataset.wheelList as Side,seats:[],byId:new Map(),
            viewport,max,pivot:list.scrollTop+viewport/2,lastTop:list.scrollTop,moving:false,
            cyclic:false,period:0,logical:list.scrollTop};
          const modeChanged=reel.cyclic!==cyclic;
          const priorViewport=reel.viewport;
          const geometryChanged=!old||modeChanged||period!==reel.period||viewport!==priorViewport||
            seats.length!==reel.seats.length||seats.some((v,i)=>v.id!==reel.seats[i]?.id||v.center!==reel.seats[i]?.center||v.height!==reel.seats[i]?.height);
          reel.seats=seats;reel.byId=new Map(seats.map(seat=>[seat.id,seat]));
          reel.viewport=viewport;reel.max=max;reel.period=period;reel.cyclic=cyclic;
          if(cyclic){
            if(list.dataset.wheelCyclic!=='true')list.dataset.wheelCyclic='true';
            if(!old||geometryChanged){
              const prior=oldNearest&&reel.byId.get(oldNearest.id);
              const anchorAt=prior?wheelCycleTarget(prior.center-priorDelta,oldPosition+priorViewport/2,period):oldPosition+viewport/2;
              const next=anchorAt-viewport/2,shift=next-oldPosition;
              reel.logical=next;reel.lastTop=next;reel.pivot=next+viewport/2;
              if(manual?.reel===reel){manual.from+=shift;if(manual.precise!==undefined)manual.precise+=shift;if(manual.target!==undefined)manual.target+=shift;manual.offset=0;}
              if(drag?.reel===reel)drag.top+=shift;
              if(touchDrag?.reel===reel)touchDrag.top+=shift;
              reel.glide=undefined;
              if(!manual)needsTargets=true;
            }
            if(list.scrollTop!==0)list.scrollTo({top:0,behavior:'instant'});
          }else{
            if(list.dataset.wheelCyclic)delete list.dataset.wheelCyclic;
            if(modeChanged){
              for(const s of seats){s.pose=undefined;s.offstage=false;delete s.element.dataset.wheelOffstage;s.element.style.removeProperty('--wheel-cycle-y');}
              const prior=oldNearest&&reel.byId.get(oldNearest.id);
              if(prior&&firstSeat&&lastSeat){
                const to=wheelScrollForAnchor(prior.center,viewport,max,firstSeat.center,lastSeat.center);
                list.scrollTo({top:to,behavior:'instant'});reel.lastTop=list.scrollTop;
              }
              if(manual?.reel===reel){manual.from=list.scrollTop;manual.precise=undefined;manual.target=undefined;manual.offset=0;manual.velocity=0;}
              reel.glide=undefined;needsTargets=!manual;
            }
            if(!old||modeChanged)reel.pivot=anchor(reel,list.scrollTop);
          }
          reels.set(list,reel);
        }
        for (const item of observed) if (!nextObserved.has(item)) { observer.unobserve(item); observed.delete(item); }
        for (const item of nextObserved) if (!observed.has(item)) { observer.observe(item); observed.add(item); }
      }
      // A planning-only monitor can have one member and only a few actual
      // receipts. Dock its whole short column to the live row, not to the top
      // of an empty reel. Never fabricate spacer rows, move a manual selection
      // or translate the stacked mobile layout. No work on animation frames.
      let compactDock:HTMLElement|undefined,compactDockY=0;
      function undock(){
        if(compactDock){delete compactDock.dataset.compactDocked;compactDock.style.removeProperty('--monitor-compact-dock-y');}
        compactDock=undefined;compactDockY=0;
      }
      function syncCompactDock(){
        const a=[...reels.values()].find(r=>r.side==='agent'),f=[...reels.values()].find(r=>r.side==='flow');
        const section=a?.list.closest<HTMLElement>('.monitor-floating-fleet'),flowSection=f?.list.closest<HTMLElement>('.monitor-center');
        const live=f?.seats.find(x=>x.element.dataset.taskState==='running');
        if(!a||!f||!section||!flowSection||!live||a.seats.length!==1||a.seats[0]!.element.dataset.wheelState!=='running'||
          f.seats.length>3||a.max>1||f.max>1||f.seats.some(x=>!x.id.startsWith('call:'))){undock();return;}
        if(compactDock!==section)undock();
        const left=a.list.getBoundingClientRect(),right=f.list.getBoundingClientRect();
        if(right.left<left.right){undock();return;}
        const naturalCentre=left.top-compactDockY+a.seats[0]!.center-a.list.scrollTop;
        const target=right.top+live.center-f.list.scrollTop;
        const capacity=flowSection.getBoundingClientRect().bottom-(section.getBoundingClientRect().bottom-compactDockY);
        const next=Math.round(clamp(target-naturalCentre,0,Math.max(0,capacity))*4)/4;
        if(!next){undock();return;}
        if(compactDock===section&&next===compactDockY)return;
        compactDock=section;compactDockY=next;
        section.style.setProperty('--monitor-compact-dock-y',next+'px');section.dataset.compactDocked='true';
      }
      // Cards may receive or disclose a new source socket halfway through a
      // breath. Sync just its compositor animation once at start. This keeps
      // the SVG endpoint stationary without animating an inherited property,
      // reading layout at frame rate or restarting the card when data arrives.
      function syncSocket(event:AnimationEvent) {
        if(event.animationName!=='monitor-socket-stay'||!(event.target instanceof HTMLElement))return;
        const socket=event.target,card=socket.closest<HTMLElement>('article.monitor-agent-card');
        const named=(e:HTMLElement|undefined|null,name:string)=>e?.getAnimations().find(a=>'animationName' in a && a.animationName===name);
        const lift=named(card,'monitor-surface-float'),pin=named(socket,event.animationName);
        if(!lift||!pin)return;
        if(lift.playState==='running'&&lift.startTime!==null)pin.startTime=lift.startTime;
        else if(lift.currentTime!==null)pin.currentTime=lift.currentTime;
        // Disclosure can measure a new port before its animation clock has joined
        // the floating card. Repaint that port once after phase alignment; never
        // run a geometry measurement on every floating frame.
        geometryDirty=true;schedule();
      }
      host.addEventListener('animationstart',syncSocket);
      function cancelPending() {cancelAnimationFrame(frame);clearTimeout(fallback);frame=fallback=0;}
      function schedule() {
        if(disposed||frame||fallback)return;
        frame=requestAnimationFrame(tick);
        fallback=window.setTimeout(()=>tick(performance.now()),100);
      }
      function setTarget(reel:Reel,timestamp:number,instant:boolean,id=preferred(reel)) {
        if(manual)return;
        const seat=reel.byId.get(id??''),top=position(reel);
        if(!seat){reel.glide=undefined;reel.pivot=anchor(reel,top);return;}
        const to=reel.cyclic?wheelCycleTarget(seat.center-reel.viewport/2,top,reel.period):wheelScrollForAnchor(seat.center,reel.viewport,reel.max,reel.seats[0]!.center,reel.seats.at(-1)!.center);
        const pivotTo=reel.cyclic?to+reel.viewport/2:seat.center;
        if(instant||(Math.abs(top-to)<1&&Math.abs(reel.pivot-pivotTo)<1)){
          reel.glide={started:timestamp,duration:0,from:top,to,pivotFrom:reel.pivot,pivotTo};return;
        }
        if(reel.glide&&Math.abs(reel.glide.to-to)<1&&Math.abs(reel.glide.pivotTo-pivotTo)<1)return;
        reel.glide={started:timestamp,duration:wheelSnapDuration(Math.max(Math.abs(top-to),Math.abs(reel.pivot-pivotTo)),reel.viewport),
          from:top,to,pivotFrom:reel.pivot,pivotTo};
      }
      function completeManual(session:Manual) {
        if(disposed||manual!==session||session.held)return;
        refreshLayout();
        const seat=nearest(session.reel);
        if(seat)pick(session.reel,seat);else{manual=undefined;schedule();}
      }
      function endManual(session:Manual,delay=120) {
        clearTimeout(finish);
        if(session.held||manual!==session)return;
        finish=window.setTimeout(()=>{
          if(disposed||manual!==session||session.held)return;
          if(session.mode==='spring'&&session.target!==undefined){schedule();return;}
          completeManual(session);
        },delay);
      }

      function tick(timestamp:number) {
        cancelPending();if(disposed)return;
        const wasDirty=layoutDirty;
        refreshLayout();
        if(wasDirty&&!manual)syncCompactDock();
        if(pending&&(props.current.focus[pending.side]===pending.id||![...reels.values()].some(r=>r.side===pending!.side&&r.byId.has(pending!.id))))pending=undefined;
        if(needsTargets||(wasDirty&&!manual&&(props.current.following||[...reels.values()].some(r=>r.glide)))){
          if(!manual) for(const reel of reels.values()){
            // Before the state transaction commits, only its source is allowed
            // to snap. The peer is resolved from the actual committed ID pair.
            if(!pending||pending.side===reel.side)setTarget(reel,timestamp,first||preferInstant(),pending?.id??preferred(reel));
          }
          needsTargets=false;
        }
        first=false;
        let springDone:Manual|undefined;
        const plans=[...reels.values()].map(reel=>{
          const top=position(reel),oldSelected=reel.selected;
          const selected=reel.byId.get(preferred(reel)??'')?.element;
          let nextTop=top,pivot=reel.pivot,moving=false;
          const session=manual?.reel===reel?manual:undefined;
          if(session){
            if(session.mode==='drag'&&session.target!==undefined)nextTop=limited(reel,session.target);
            else if(session.mode==='spring'&&session.target!==undefined){
              const target=limited(reel,session.target);
              const step=preferInstant()?{position:target,velocity:0,done:true}:
                wheelSpring(session.precise??top,target,session.velocity,(timestamp-session.frameAt)/1000);
              // Native scrollTop is rounded to device pixels. Feeding it back every frame can
              // prevent a finite spring reaching its target at fractional zoom.
              nextTop=step.position;session.precise=step.position;session.velocity=step.velocity;session.frameAt=timestamp;
              if(step.done){session.target=undefined;springDone=session;}
            }
            const traveled=Math.abs(nextTop-session.from);
            pivot=anchor(reel,nextTop)+session.offset*Math.exp(-traveled/Math.max(24,reel.viewport*.16));
            moving=true;
          }else if(reel.glide){
            const g=reel.glide,p=preferInstant()||!g.duration?1:clamp((timestamp-g.started)/g.duration,0,1);
            const ease=wheelEase(p);
            nextTop=g.from+(g.to-g.from)*ease;pivot=g.pivotFrom+(g.pivotTo-g.pivotFrom)*ease;
            moving=p<1;if(!moving)reel.glide=undefined;
          }else if(wasDirty||top!==reel.lastTop){
            pivot=reel.cyclic?anchor(reel,top):reel.byId.get(preferred(reel)??'')?.center??anchor(reel,top);
          }
          return {reel,top,nextTop,pivot,moving,selected,oldSelected};
        });
        let changed=geometryDirty;geometryDirty=false;
        for(const {reel,top,nextTop,pivot,moving,selected,oldSelected}of plans){
          if(Math.abs(nextTop-top)>.01){
            if(reel.cyclic)reel.logical=nextTop;
            else reel.list.scrollTo({top:nextTop,behavior:'instant'});
            changed=true;
          }
          if(Math.abs(top-reel.lastTop)>.001||Math.abs(pivot-reel.pivot)>.001)changed=true;
          reel.lastTop=nextTop;reel.pivot=pivot;
          const published=nextTop.toFixed(2);
          if(reel.published!==published){reel.published=published;reel.list.dataset.wheelPosition=published;}
          const focalY=clamp(pivot-nextTop,0,reel.viewport).toFixed(1)+'px';
          if(reel.focalY!==focalY){reel.focalY=focalY;reel.list.style.setProperty('--wheel-focal-y',focalY);}

          if(reel.moving!==moving){reel.moving=moving;changed=true;if(moving)reel.list.dataset.wheelMoving='true';else delete reel.list.dataset.wheelMoving;}
          if(oldSelected!==selected){if(oldSelected)delete oldSelected.dataset.wheelCentered;if(selected)selected.dataset.wheelCentered='true';reel.selected=selected;changed=true;}
          for(const seat of reel.seats){
            const delta=anchorDelta(reel,seat.center,pivot);
            // Every mapped seat is unique. Wrapping occurs strictly outside
            // the clipped viewport. Park far seats at one offscreen position;
            // only actual neighbors receive per-frame transform writes.
            const offstage=reel.cyclic&&Math.abs(delta)>reel.viewport/2+seat.height/2+24;
            const pose=wheelPose(delta,reel.viewport);
            const liveAgentReel=reel.side==='agent'&&reel.list.dataset.wheelRunning==='true';
            const scale=liveAgentReel?pose.scale.toFixed(3):'1.000';
            const translate=reel.cyclic?(offstage?-seat.center-seat.height/2-40:reel.viewport/2+delta-seat.center).toFixed(2):'';
            const signature=scale+':'+translate;
            if(seat.offstage!==offstage){seat.offstage=offstage;if(offstage)seat.element.dataset.wheelOffstage='true';else delete seat.element.dataset.wheelOffstage;changed=true;}
            if(seat.pose===signature)continue;
            seat.pose=signature;seat.element.style.setProperty('--wheel-scale',scale);

            if(reel.cyclic)seat.element.style.setProperty('--wheel-cycle-y',translate+'px');else seat.element.style.removeProperty('--wheel-cycle-y');
            changed=true;
          }
        }
        if(changed)host.dispatchEvent(new Event('monitor-wheel-layout'));
        if(springDone&&!springDone.held&&manual===springDone)endManual(springDone,Math.max(0,110-(performance.now()-springDone.lastInput)));
        if(manual?.mode==='spring'&&manual.target!==undefined||[...reels.values()].some(reel=>reel.glide))schedule();
      }

      sync.current=()=>{
        // An explicit false→true follow action is the *only* automatic
        // authority reset. A stale telemetry/render while held cannot do it.
        const resumed=props.current.following&&!wasFollowing;wasFollowing=props.current.following;
        if(resumed){clearTimeout(finish);manual=undefined;pending=undefined;drag=undefined;touchDrag=undefined;for(const reel of reels.values())reel.glide=undefined;}
        needsTargets=true;layoutDirty=true;geometryDirty=true;tick(performance.now());
      };
      function reelFor(list:HTMLElement|null){if(!list)return;refreshLayout();return reels.get(list);}
      function pick(reel:Reel,seat:Seat){
        if(!seat.id)return;
        clearTimeout(finish);manual=undefined;pending={side:reel.side,id:seat.id};
        props.current.onPick(reel.side,seat.id);
        // Re-measure the real seat layout after selection changes card content.
        layoutDirty=true;needsTargets=true;schedule();
      }
      function began(reel:Reel,mode:Manual['mode'],held=false){
        const now=performance.now();
        if(manual?.reel!==reel){
          clearTimeout(finish);pending=undefined;for(const item of reels.values())item.glide=undefined;
          const from=position(reel);
          manual={reel,from,offset:reel.pivot-anchor(reel,from),mode,held,lastInput:now,frameAt:now,velocity:0};
          props.current.onManual();schedule();
        }else{
          clearTimeout(finish);if(manual.mode!==mode){manual.mode=mode;manual.precise=undefined;manual.target=undefined;manual.velocity=0;manual.frameAt=now;}
          manual.held=held||manual.held;manual.lastInput=now;
        }
        return manual;
      }
      function scroll(event:Event){
        const list=event.target as HTMLElement;if(!list.matches?.(listSelector))return;
        const reel=reels.get(list);
        if(reel?.cyclic&&list.scrollTop!==0){list.scrollTo({top:0,behavior:'instant'});}
        if(manual?.reel.list===list&&manual.mode==='native'&&!manual.held)endManual(manual);
        geometryDirty=true;schedule();
      }
      function wheel(event:WheelEvent){
        const target=event.target as HTMLElement;
        if(target.closest('.monitor-agent-jobs')||!event.deltaY||event.ctrlKey||event.shiftKey)return;
        const reel=reelFor(target.closest<HTMLElement>(listSelector));
        if(!reel||(!reel.cyclic&&reel.max<=1))return;
        const coarse=!preferInstant()&&(event.deltaMode!==0||Math.abs(event.deltaY)>=80);
        const delta=event.deltaY*(event.deltaMode===1?40:event.deltaMode===2?reel.viewport*.8:1);
        if(coarse){
          event.preventDefault();
          const s=began(reel,'spring'),top=position(reel);
          const reverse=s.target!==undefined&&Math.sign(s.target-top)!==Math.sign(delta);
          const from=reverse?top:s.target??top;
          if(reverse||Math.sign(s.velocity)!==Math.sign(delta)){s.velocity=0;s.precise=top;}
          // Bound any one accumulated target to a full circumference. Normal
          // fast consecutive input may take many laps, but a huge synthetic
          // input cannot create an enormous invisible velocity.
          const raw=from+delta;
          s.target=limited(reel,reel.cyclic?clamp(raw,top-reel.period,top+reel.period):raw);s.held=false;
          endManual(s,110);schedule();
        }else if(reel.cyclic){
          // Pixel-precise trackpad events already include native inertia.
          // Consume that stream directly on the logical circular position.
          event.preventDefault();
          const s=began(reel,'drag'),top=position(reel);
          s.target=(s.target??top)+delta;s.held=false;
          endManual(s);schedule();
        }else{
          const s=began(reel,'native');
          if(!s.held)endManual(s);
        }
      }
      function touchStart(event:TouchEvent){
        const target=event.target as HTMLElement;if(target.closest('.monitor-agent-jobs'))return;
        const reel=reelFor(target.closest<HTMLElement>(listSelector));
        if(!reel||(!reel.cyclic&&reel.max<=1))return;
        if(!reel.cyclic){began(reel,'native',true);return;}
        if(event.touches.length!==1)return;
        const touch=event.touches[0]!;
        touchDrag={reel,pointer:touch.identifier,y:touch.clientY,lastY:touch.clientY,top:position(reel),at:performance.now(),velocity:0,active:false};
        began(reel,'drag',true);
      }
      function touchMove(event:TouchEvent){
        if(!touchDrag)return;
        const point=[...event.touches].find(t=>t.identifier===touchDrag!.pointer);
        if(!point)return;
        const delta=point.clientY-touchDrag.y;
        if(!touchDrag.active&&Math.abs(delta)<4)return;
        touchDrag.active=true;event.preventDefault();
        const now=performance.now(),s=began(touchDrag.reel,'drag',true);
        touchDrag.velocity=clamp(-(point.clientY-touchDrag.lastY)/Math.max(8,now-touchDrag.at)*1000,-2200,2200);
        touchDrag.lastY=point.clientY;touchDrag.at=now;
        s.target=touchDrag.top-delta;schedule();
      }
      function touchEnd(){
        const ended=touchDrag;touchDrag=undefined;
        if(ended&&manual?.reel===ended.reel){
          const s=manual;
          if(!ended.active){manual=undefined;clearTimeout(finish);schedule();return;}
          const velocity=!preferInstant()&&performance.now()-ended.at<90?ended.velocity:0;
          s.mode='spring';s.precise=s.target??position(s.reel);s.held=false;s.frameAt=performance.now();s.lastInput=s.frameAt;
          s.target=(s.target??position(s.reel))+velocity*.12;s.velocity=velocity;
          suppressClickUntil=performance.now()+350;endManual(s);schedule();return;
        }
        if(manual?.mode==='native'){manual.held=false;endManual(manual);}
      }
      function pointerDown(event:PointerEvent){
        if(event.pointerType!=='mouse'||event.button!==0||event.altKey||event.metaKey||event.ctrlKey)return;
        const target=event.target as HTMLElement;
        if(target.closest(disclosureSelector+',summary,.monitor-trace-link,.monitor-agent-locate'))return;
        const reel=reelFor(target.closest<HTMLElement>(listSelector));if(!reel||(!reel.cyclic&&reel.max<=1))return;
        const bounds=reel.list.getBoundingClientRect();
        if(!reel.cyclic&&target===reel.list&&event.clientX>=bounds.right-18){scrollbarPointer=event.pointerId;began(reel,'native',true);return;}
        drag={reel,pointer:event.pointerId,y:event.clientY,top:position(reel),lastY:event.clientY,at:performance.now(),velocity:0,active:false};
        began(reel,'native',true);
      }
      function pointerMove(event:PointerEvent){
        if(!drag||drag.pointer!==event.pointerId||!(event.buttons&1))return;
        const delta=event.clientY-drag.y;
        if(!drag.active&&Math.abs(delta)<5)return;
        const now=performance.now();
        if(!drag.active){drag.active=true;drag.reel.list.setPointerCapture?.(event.pointerId);}
        event.preventDefault();
        const s=began(drag.reel,'drag',true),dt=Math.max(8,now-drag.at);
        drag.velocity=clamp(-(event.clientY-drag.lastY)/dt*1000,-2200,2200);
        drag.lastY=event.clientY;drag.at=now;
        s.target=limited(drag.reel,drag.top-delta);schedule();
      }
      function pointerUp(event:PointerEvent){
        if(scrollbarPointer===event.pointerId){scrollbarPointer=undefined;if(manual){manual.held=false;endManual(manual);}return;}
        if(!drag||drag.pointer!==event.pointerId)return;
        const ended=drag;drag=undefined;
        if(ended.active&&manual?.reel===ended.reel){
          const s=manual,top=s.target??position(s.reel);
          suppressClickUntil=performance.now()+350;
          if(ended.reel.list.hasPointerCapture?.(event.pointerId))ended.reel.list.releasePointerCapture(event.pointerId);
          // Native touch uses OS momentum; mouse release gets a small bounded
          // projection that naturally decays into the same centered snap.
          const velocity=performance.now()-ended.at<90?ended.velocity:0;
          s.mode='spring';s.precise=top;s.held=false;s.frameAt=performance.now();s.lastInput=s.frameAt;
          s.target=limited(s.reel,top+(preferInstant()?0:velocity*.12));s.velocity=preferInstant()?0:velocity;
          endManual(s,110);schedule();
        }else if(manual?.reel===ended.reel){
          manual=undefined;clearTimeout(finish);schedule();
        }
      }
      function key(event:KeyboardEvent){
        if(!['ArrowUp','ArrowDown','PageUp','PageDown','Home','End'].includes(event.key)||event.altKey||event.ctrlKey||event.metaKey)return;
        const target=event.target as HTMLElement;if(target.closest(disclosureSelector))return;
        const reel=reelFor(target.closest<HTMLElement>(listSelector));if(!reel||!reel.seats.length)return;
        const oldId=target.closest<HTMLElement>(seatSelector)?.dataset.wheelSeat??(pending?.side===reel.side?pending.id:preferred(reel));
        const old=reel.byId.get(oldId??'')??nearest(reel),index=Math.max(0,old?reel.seats.indexOf(old):0);
        const count=Math.max(1,Math.floor(reel.viewport/Math.max(1,old?.height??1))-1);
        const next=event.key==='Home'?0:event.key==='End'?reel.seats.length-1:
          (reel.cyclic?wheelCycleIndex(index,(event.key.endsWith('Up')?-1:1)*(event.key.startsWith('Page')?count:1),reel.seats.length):
          clamp(index+(event.key.endsWith('Up')?-1:1)*(event.key.startsWith('Page')?count:1),0,reel.seats.length-1));
        event.preventDefault();event.stopPropagation();
        const seat=reel.seats[next]!;pick(reel,seat);
        if(target!==reel.list)seat.element.querySelector<HTMLElement>('button')?.focus({preventScroll:true});
      }
      function focusIn(event:FocusEvent){
        const target=event.target as HTMLElement;if(!target.matches(':focus-visible')||manual?.held)return;
        const reel=reelFor(target.closest<HTMLElement>(listSelector)),seat=reel?.byId.get(target.closest<HTMLElement>(seatSelector)?.dataset.wheelSeat??'');
        if(!reel||!seat)return;
        const flow=target.closest<HTMLElement>('[data-flow-row],[data-current-task]'),id=flow?.dataset.flowRow??flow?.dataset.currentTask;
        if(id){if(props.current.focus.flow!==id){pending={side:'flow',id};props.current.onPick('flow',id);}}
        else if(preferred(reel)!==seat.id)pick(reel,seat);
      }
      function click(event:MouseEvent){
        if(event.detail>0&&performance.now()<suppressClickUntil){event.preventDefault();event.stopPropagation();return;}
        const target=event.target as HTMLElement,reel=reelFor(target.closest<HTMLElement>(listSelector));
        const seat=reel?.byId.get(target.closest<HTMLElement>(seatSelector)?.dataset.wheelSeat??'');if(!reel||!seat)return;
        const flow=target.closest<HTMLElement>('[data-current-task],[data-flow-row]'),flowId=flow?.dataset.currentTask??flow?.dataset.flowRow;
        if(flowId){clearTimeout(finish);manual=undefined;pending={side:'flow',id:flowId};props.current.onPick('flow',flowId);needsTargets=true;schedule();}
        else if(target.closest('.monitor-agent-top,.monitor-task'))pick(reel,seat);
      }
      const observer=new ResizeObserver(()=>{layoutDirty=true;schedule();});
      const mutations=new MutationObserver(records=>{
        if(records.some(record=>record.type==='attributes'||[...record.addedNodes,...record.removedNodes].some(n=>n.nodeType===1&&((n as Element).matches(listSelector+','+seatSelector)||(n as Element).querySelector(listSelector+','+seatSelector))))){
          layoutDirty=true;schedule();
        }
      });
      const motionPreference=()=>{needsTargets=true;schedule();};
      mutations.observe(host,{childList:true,subtree:true,attributes:true,attributeFilter:["data-wheel-running"]});
      reduced.addEventListener('change',motionPreference);
      document.addEventListener('visibilitychange',motionPreference);
      host.addEventListener('scroll',scroll,true);
      host.addEventListener('wheel',wheel,{capture:true,passive:false});
      host.addEventListener('touchstart',touchStart,{capture:true,passive:true});
      host.addEventListener('touchmove',touchMove,{capture:true,passive:false});
      host.addEventListener('touchend',touchEnd,true);
      host.addEventListener('touchcancel',touchEnd,true);
      host.addEventListener('pointerdown',pointerDown,true);
      host.addEventListener('pointermove',pointerMove,true);
      window.addEventListener('pointerup',pointerUp,true);
      window.addEventListener('pointercancel',pointerUp,true);
      host.addEventListener('keydown',key,true);
      host.addEventListener('focusin',focusIn,true);
      host.addEventListener('click',click,true);
      tick(performance.now());
      disconnect=()=>{
        undock();host.removeEventListener('animationstart',syncSocket);
        cancelPending();clearTimeout(finish);mutations.disconnect();observer.disconnect();
        reduced.removeEventListener('change',motionPreference);document.removeEventListener('visibilitychange',motionPreference);
        host.removeEventListener('scroll',scroll,true);host.removeEventListener('wheel',wheel,true);
        host.removeEventListener('touchstart',touchStart,true);host.removeEventListener('touchmove',touchMove,true);host.removeEventListener('touchend',touchEnd,true);host.removeEventListener('touchcancel',touchEnd,true);
        host.removeEventListener('pointerdown',pointerDown,true);host.removeEventListener('pointermove',pointerMove,true);
        window.removeEventListener('pointerup',pointerUp,true);window.removeEventListener('pointercancel',pointerUp,true);
        host.removeEventListener('keydown',key,true);host.removeEventListener('focusin',focusIn,true);host.removeEventListener('click',click,true);sync.current=undefined;
      };
    };
    if(root.current)connect();else queueMicrotask(connect);
    return()=>{disposed=true;disconnect?.();};
  },[root,enabled]);
  usePositionEffect(()=>{if(enabled)sync.current?.();},[enabled,focus.agent,focus.flow,following]);
}
