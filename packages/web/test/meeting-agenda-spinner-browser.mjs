import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';

// Isolated fixture: actual meeting route, no model or user workspace.
export const agendaFirst = '议题首行：梳理离线图书馆借阅、归还、数据迁移和现场验收的完整交付方案';
export const agendaLast = '最后验收：保留所有借还记录';
export const agendaFixture={mode:'active',text:agendaFirst+'，'+('核对启动、回滚、审批和离线数据一致性；'.repeat(95))+'\n\n- '+agendaLast};

export function agendaSpinnerFixture(room) {
  const start=room.turns[0].startedAt;
  const host={...room.turns[0],id:'agenda-host',lane:'主持人',speakerKind:'host',title:'整理会议意见',
    agentId:room.host.agentId,model:room.host.model,status:agendaFixture.mode==='settled'?'completed':'running',
    finishedAt:agendaFixture.mode==='settled'?room.updatedAt:undefined};
  const statuses=[
    {status:'running',title:'定向发言',finishedAt:undefined},
    {status:'running',title:'定向发言',queue:{reason:'model',queuedAt:start},finishedAt:undefined},
    {status:'running',title:'独立评审',finishedAt:undefined},
    {status:'completed',finishedAt:room.updatedAt},
    {status:'interrupted',finishedAt:room.updatedAt},
    {status:'failed',finishedAt:room.updatedAt},
    {status:'running',skipped:true,finishedAt:undefined},
    {status:'running',finishedAt:room.updatedAt},
  ];
  return {...room,agenda:agendaFixture.text,turns:[host,...room.turns.map((turn,i)=>({...turn,...statuses[i]}))]};
}

export async function agendaSpinnerChecks({set,go,ev,wait,shot,cdp,baseline,errors,writes,metrics,refreshFailure}) {
  const roster='.meeting-setup .meeting-member';
  const agenda='[data-meeting-agenda]';
  const count=8+1;
  const key=async (k,code,vk)=>{for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{
      type,key:k,code,windowsVirtualKeyCode:vk,...(type==='keyDown'&&k==='Enter'?{text:'\r'}:{})});};
  const capture=()=>ev(`Array.from(document.querySelectorAll("${roster}"),card=>{
    const status=card.querySelector(".meeting-seat-status"), icon=status.querySelector("svg"), css=getComputedStyle(icon);
    return {state:status.dataset.memberState,active:card.dataset.active,text:status.textContent,transform:css.transform,animation:css.animationName,duration:css.animationDuration,timing:css.animationTimingFunction,iterations:css.animationIterationCount};
  })`);
  const inspectAgenda=selector=>ev(`(()=>{const detail=document.querySelector(${JSON.stringify(selector)}),summary=detail.querySelector("summary"),preview=summary.querySelector(".meeting-agenda-preview");
    return {expanded:detail.open,preview:preview?.innerText,whiteSpace:preview?getComputedStyle(preview).whiteSpace:undefined,previewDisplay:preview?getComputedStyle(preview).display:undefined,overflows:!!preview&&preview.scrollWidth>preview.clientWidth,summaryHeight:summary.getBoundingClientRect().height,
      outerOverflow:Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth),fullContent:!!detail.querySelector(".meeting-agenda-body")};})()`);
  const verifyCollapsed=async selector=>{
    await wait('(()=>{const d=document.querySelector('+JSON.stringify(selector)+');return !!d&&!d.open&&!d.querySelector(".meeting-agenda-body")})()');
    const m=await inspectAgenda(selector);assert.equal(m.expanded,false);assert.equal(m.fullContent,false);assert(m.summaryHeight<=42,JSON.stringify(m));
    assert.equal(m.outerOverflow,0);if(selector.includes('.meeting-monitor'))assert.equal(m.preview,undefined);else{assert.equal(m.whiteSpace,'nowrap');assert(m.preview.startsWith(agendaFirst));assert(m.overflows||m.preview.endsWith('…'));}return m;
  };
  const verifyExpanded=async selector=>{
    await wait('!!document.querySelector('+JSON.stringify(selector+'[open] .meeting-agenda-body')+')');
    const details=await ev(`(()=>{const d=document.querySelector(${JSON.stringify(selector)}),body=d.querySelector('.meeting-agenda-body');
      return {text:d.innerText,body:body.innerText,preview:d.querySelector('.meeting-agenda-preview')?getComputedStyle(d.querySelector('.meeting-agenda-preview')).display:undefined,overflow:Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth),bodyHeight:body.clientHeight,bodyScroll:body.scrollHeight};})()`);
    assert.equal(details.preview,selector.includes('.meeting-monitor')?undefined:'none');assert(details.body.includes(agendaLast));assert.equal(details.text.split(agendaFirst).length-1,1);assert.equal(details.overflow,0);
    assert(details.bodyScroll>=details.bodyHeight);return {bodyHeight:details.bodyHeight,bodyScroll:details.bodyScroll};
  };
  const toggle=async (selector,keyboard=false)=>{
    const expr='document.querySelector('+JSON.stringify(selector+' > summary')+')';
    if(keyboard){await ev(expr+'.focus()');await key('Enter','Enter',13);}else await ev(expr+'.click()');
  };
  for(const [width,height] of [[1920,1080],[1280,800],[900,850],[390,844]]) {
    await set(width,height);await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    await go('roles');await wait('document.querySelectorAll('+JSON.stringify(roster)+').length==='+count);
    const one=await capture();await sleep(160);const two=await capture();
    await shot('agenda-roles-'+width);
    if(baseline){metrics['roles'+width]={spinner:one[0],changed:one[0].transform!==two[0].transform};await go('flow');await wait('!!document.querySelector(".relay-objective h3")');await shot('agenda-monitor-'+width);
      metrics['flow'+width]=await ev('({objectiveHeight:document.querySelector(".relay-objective").getBoundingClientRect().height,headingHeight:document.querySelector(".relay-objective h3").getBoundingClientRect().height})');continue;}
    assert.equal(one[0].text,'主持处理中');assert(one[0].transform!==two[0].transform);
    for(const [i,row] of one.entries()){
      if(['running','reviewing'].includes(row.state)&&row.active==='true'){
        assert.equal(row.animation,'meeting-call-spin');assert.equal(row.duration,'1s');assert.equal(row.timing,'linear');assert.equal(row.iterations,'infinite');assert.notEqual(row.transform,two[i].transform);
      }else{assert.equal(row.animation,'none',JSON.stringify(row));assert.equal(row.transform,two[i].transform);}
    }
    assert.deepEqual(one.map(x=>x.state),['running','running','queued','reviewing','completed','interrupted','failed','skipped','pending']);
    const roleAgenda='.meeting-setup '+agenda;
    const roleCollapsed=await verifyCollapsed(roleAgenda);await toggle(roleAgenda,true);const roleExpanded=await verifyExpanded(roleAgenda);await shot('agenda-roles-expanded-'+width);
    await toggle(roleAgenda,true);await wait('!document.querySelector('+JSON.stringify(roleAgenda)+').open');await verifyCollapsed(roleAgenda);
    // Reduced-motion state remains informative but static, even for real calls.
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    const reduced=await capture();await sleep(120);const reducedLater=await capture();assert(reduced.every((r,i)=>r.animation==='none'&&r.transform===reducedLater[i].transform));
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    await go('flow');const flowAgenda='.meeting-monitor '+agenda;const flowCollapsed=await verifyCollapsed(flowAgenda);await shot('agenda-monitor-'+width);
    await toggle(flowAgenda);const flowExpanded=await verifyExpanded(flowAgenda);await shot('agenda-monitor-expanded-'+width);
    await go('roles');await verifyCollapsed(roleAgenda); // route re-entry
    await go('discussion');await wait('!!document.querySelector("[data-chat-drawer=brief]")');
    await ev('document.querySelector("[data-chat-drawer=brief]").click()');const drawerAgenda='dialog[open] '+agenda;
    const drawerCollapsed=await verifyCollapsed(drawerAgenda);await toggle(drawerAgenda,true);await verifyExpanded(drawerAgenda);await ev('document.querySelector(".meeting-drawer-close").click()');
    metrics['width'+width]={states:one.map(r=>r.state),spinning:one.filter(r=>r.animation==='meeting-call-spin').length,transformBefore:one[0].transform,transformAfter:two[0].transform,roleCollapsed,roleExpanded,flowCollapsed,flowExpanded,drawerCollapsed,reducedMotion:reduced.every(r=>r.animation==='none')};
  }
  if(!baseline){
    await set(1280,800);await go('roles');await wait('document.querySelector('+JSON.stringify(roster)+'+" [data-member-state=running]")!==null');
    // A snapshot failure must stop the spinner before the next receipt.
    refreshFailure(true);await ev('document.querySelector("[data-meeting-refresh]").click()');
    await wait('document.querySelector(".meeting-setup .meeting-member .meeting-seat-status").dataset.memberState==="pending"');
    assert((await capture()).every(r=>r.animation==='none'));
    refreshFailure(false);await ev('document.querySelector("[data-meeting-refresh]").click()');
    await wait('document.querySelector(".meeting-setup .meeting-member .meeting-seat-status").dataset.memberState==="running"');
    agendaFixture.mode='settled';await ev('document.querySelector("[data-meeting-refresh]").click()');
    await wait('document.querySelector(".meeting-setup .meeting-member .meeting-seat-status").dataset.memberState==="completed"');assert.equal((await capture())[0].animation,'none');
    const saved=agendaFixture.text;agendaFixture.text=' \n\t ';await go('flow');const sel='.meeting-monitor '+agenda;
    await verifyCollapsed(sel);
    await toggle(sel,true);await wait('document.querySelector('+JSON.stringify(sel+' .meeting-agenda-body')+')?.innerText==="暂无会议议题"');
    agendaFixture.text=saved;await go('flow');await verifyCollapsed(sel);
    metrics.receipts={staleStops:true,settledStops:true,emptyAgenda:true,reEntryCollapsed:true};
  }
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);console.log('Meeting agenda and spinner:',JSON.stringify(metrics));
}
