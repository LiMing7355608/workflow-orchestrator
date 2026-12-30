// Run: node test/monitor-wheel-cycle-browser.mjs DIST EVIDENCE --density [--before]
// Replays six-model / ten-node monitor through its actual route; all HTTP is fixture GET.
// Real CSS pixels and device pixels are varied together (desktop zoom), not a screenshot zoom.
import assert from 'node:assert/strict';
import {writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
function measurements(){
  const list=document.querySelector('[data-wheel-list=agent]'),meta=document.querySelector('.monitor-coordinator-meta')??document.querySelector('.monitor-coordinator-identity');
  const cli=meta.querySelector('.model-route-label').getBoundingClientRect(),badge=meta.querySelector('.reasoning-badge').getBoundingClientRect(),title=document.querySelector('.monitor-objective h4'),t=getComputedStyle(title);
  const byModel=[...list.querySelectorAll('article.monitor-agent-card')].map(card=>({name:card.querySelector('.model-name-label').innerText,slot:card.querySelector('.monitor-agent-facts .monitor-agent-slots')?.innerText,height:card.offsetHeight,tooltip:card.querySelector('.monitor-agent-top').title}));
  return {byModel,title:title.innerText,font:parseFloat(t.fontSize),lines:title.getBoundingClientRect().height/parseFloat(t.lineHeight),titleTooltip:title.title,metaCenter:Math.abs(cli.top+cli.height/2-badge.top-badge.height/2),clientWidth:list.clientWidth,viewport:list.clientHeight};
}
// Measure both modes of the real template at identical outer widths. Reads and
// removals finish before observers run; no artificial role/card heights. We
// can drive the naturally wrapping boundary independent of the tester's DPI.
function findModeBoundary(){
  const list=document.querySelector('[data-wheel-list=agent]'),clone=list.cloneNode(true);
  Object.assign(clone.style,{position:'fixed',top:'-5000px',left:'-4000px',visibility:'hidden',height:'360px',maxHeight:'360px',pointerEvents:'none',maxWidth:'none'});
  const parent=list.parentNode;parent.appendChild(clone);
  let best={delta:-1,w:0,finite:0,cycle:0,widthDiff:0},maxWDiff=0;
  try{for(let w=210;w<=500;w+=2){clone.style.width=w+'px';
    const read=cyclic=>{if(cyclic)clone.dataset.wheelCyclic='true';else delete clone.dataset.wheelCyclic;
      const rows=[...clone.querySelectorAll('[data-wheel-seat]')],first=rows[0],last=rows.at(-1);
      return {free:last.offsetTop+last.offsetHeight-first.offsetTop+parseFloat(getComputedStyle(clone).rowGap)-Math.max(...rows.map(x=>x.offsetHeight)),width:first.offsetWidth};
    };
    const a=read(false),b=read(true),delta=a.free-b.free;
    maxWDiff=Math.max(maxWDiff,Math.abs(b.width-a.width));if(delta>best.delta)best={delta,w,finite:a.free,cycle:b.free,widthDiff:b.width-a.width};
  }}finally{clone.remove();}
  return {...best,maxWDiff,h:Math.floor((best.finite-12+best.cycle-4)/2)};
}
function monitor(){
  const list=document.querySelector('[data-wheel-list=agent]');window.__densityObserver?.disconnect();
  const t={flips:0,centers:0};window.__density=t;const o=new MutationObserver(rs=>{for(const r of rs)if(r.attributeName==='data-wheel-cyclic'&&r.target===list)t.flips++;else if(r.attributeName==='data-wheel-centered'&&r.target.closest('[data-wheel-list]')===list)t.centers++;});
  o.observe(list,{subtree:true,attributes:true,attributeFilter:['data-wheel-cyclic','data-wheel-centered']});window.__densityObserver=o;
}

function naturalFit(){
  const list=document.querySelector('[data-wheel-list=agent]'),clone=list.cloneNode(true),r=list.getBoundingClientRect();
  Object.assign(clone.style,{position:'fixed',top:'-5000px',left:'-4000px',visibility:'hidden',height:r.height+'px',width:r.width+'px',maxHeight:'none',maxWidth:'none',pointerEvents:'none'});list.parentElement.appendChild(clone);
  try{const read=cyclic=>{if(cyclic)clone.dataset.wheelCyclic='true';else delete clone.dataset.wheelCyclic;const rows=[...clone.querySelectorAll('[data-wheel-seat]')];return rows.at(-1).offsetTop+rows.at(-1).offsetHeight-rows[0].offsetTop+parseFloat(getComputedStyle(clone).rowGap)-Math.max(...rows.map(e=>e.offsetHeight))};const finite=read(false),cycle=read(true),height=list.clientHeight;return {finite,cycle,height,width:r.width,switches:finite>=height+12&&cycle<height+4};}finally{clone.remove();}
}
async function nativeBoundary({cmd,ev,fn,before,output}) {
  const ref=process.argv[process.argv.indexOf('--geometry-from')+1],hasRef=process.argv.includes('--geometry-from');let nativeCase;
  if(hasRef){nativeCase=JSON.parse(await readFile(ref,'utf8')).native;}
  else if(before){
    // Look for a window size where the *unmodified layout*, without overriding
    // either wheel's dimensions, enters a loop on this desktop.
    look: for(let w=1060;w<=1770;w+=18){for(let h=680;h<=1120;h+=22){
      await cmd('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1.25,mobile:false});
      const g=await fn(naturalFit);
      if(g.switches){nativeCase={width:w,height:h,g};break look;}
    }}
  }
  if(!nativeCase&&!before)nativeCase={width:1078,height:988};
  if(nativeCase){
    await cmd('Emulation.setDeviceMetricsOverride',{width:nativeCase.width,height:nativeCase.height,deviceScaleFactor:1.25,mobile:false});
    await sleep(180);await fn(monitor);await sleep(710);
    nativeCase={width:nativeCase.width,height:nativeCase.height,g:await fn(naturalFit),measured:await ev('({...window.__density})')};
    if(!before)assert(nativeCase.measured.flips===0,'actual native viewport did not stabilize');
  }
  await writeFile(path.join(output,'native-boundary.json'),JSON.stringify({native:nativeCase??null},null,2));
  return nativeCase;
}

export async function checkMonitorDensity({cmd,ev,wait,shot,sweep,frameState,nav,origin,id,output,before}){
  const results=[],fn=async(f,...args)=>ev('('+f.toString()+')('+args.map(a=>JSON.stringify(a)).join(',')+')');
  await nav(1536,900);await ev('document.fonts.ready.then(()=>true)');
  const nativeResult=await nativeBoundary({cmd,ev,fn,before,output});console.log('natural viewport',JSON.stringify(nativeResult));
  const ref=process.argv.includes('--geometry-from')?JSON.parse(await readFile(path.join(path.dirname(process.argv[process.argv.indexOf('--geometry-from')+1]),'density-zoom.json'),'utf8')):[];
  for(const [physicalWidth,physicalHeight,scale] of [[1536,940,.9],[1366,860,1],[1600,960,1.1],[1920,1080,1.25],[1920,1080,1.5]]){
    const width=Math.round(physicalWidth/scale),height=Math.round(physicalHeight/scale);
    await cmd('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:scale,mobile:false});await sleep(300);
    await fn(monitor);
    const stats=await fn(measurements),boundary=await fn(findModeBoundary);await sleep(360);
    const idle=await ev('({...window.__density})');
    await shot((before?'before':'after')+'-'+scale);
    // A layout threshold at which fitting one extra word reverses the ring decision.
    // Before: the list chases its own width; fixed: both modes reserve identical space.
    const forced=ref.find(x=>x.scale===scale)?.forced??(boundary.delta>8&&boundary.h>40?boundary:{w:290,h:362});
    await fn((p)=>{const l=document.querySelector('[data-wheel-list=agent]');for(const [k,v] of Object.entries({width:p.w,minWidth:p.w,maxWidth:p.w,height:p.h,minHeight:p.h,maxHeight:p.h}))l.style[k]=v+'px';},forced);
    await sleep(150);await fn(monitor);await sleep(710);
    const threshold=await ev('({...window.__density})');
    await fn(()=>{const l=document.querySelector('[data-wheel-list=agent]');for(const k of ['width','min-width','max-width','height','min-height','max-height'])l.style.removeProperty(k);});await sleep(240);
    // Native wheel events rather than calling scrollTo. The second gesture crosses
    // the settle boundary in the opposite direction; stopped input must stay stopped.
    await sweep('agent',87.375,3,16);await sleep(650);await sweep('agent',-92.75,2,16);await sleep(1100);
    const partial=await frameState();await fn(monitor);await sleep(220);const quiet=await ev('({...window.__density})');
    const res={scale,width,height,stats,boundary,forced:{w:forced.w,h:forced.h},idle,threshold,quiet,moving:partial.reels.map(x=>x.moving),overlap:partial.reels.map(x=>x.overlaps),overflow:partial.overflow,links:partial.links,limits:partial.reels.map(x=>({side:x.side,cyclic:x.cyclic,axis:x.axisError,edgeGap:x.edgeGap}))};results.push(res);
    await writeFile(path.join(output,'density-zoom.json'),JSON.stringify(results,null,2));
    if(!before){assert.equal(boundary.maxWDiff,0,'cyclic and finite geometry must agree');assert.equal(boundary.delta,0);assert.equal(threshold.flips,0,'stationary mode thrash at threshold');assert.equal(idle.flips,0);assert.equal(quiet.flips,0);assert.equal(quiet.centers,0);assert.deepEqual(res.moving,[false,false],'native scroll springs must settle');assert.deepEqual(res.overlap,[0,0]);assert.equal(res.overflow,0);assert(res.links.every(e=>e.error!=null&&e.error<1.01),JSON.stringify(res.links));assert(stats.byModel.some(x=>x.name==='Claude Haiku 5.5'));assert(stats.byModel.every(x=>!x.slot));assert(stats.byModel.some(x=>x.tooltip.includes('I3')));assert(Math.abs(stats.lines-1)<.07,JSON.stringify(stats));assert(stats.metaCenter<=2,JSON.stringify(stats));assert.equal(stats.title,stats.titleTooltip);}
  }
  console.log('zoom evidence '+JSON.stringify(results.map(x=>({scale:x.scale,modeWidthDelta:x.boundary.maxWDiff,thresholdFlips:x.threshold.flips,settled:!x.moving.includes(true),metaCenter:x.stats.metaCenter,titleLines:x.stats.lines}))));
}
