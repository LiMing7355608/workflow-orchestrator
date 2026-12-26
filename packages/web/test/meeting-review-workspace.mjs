// Deterministic synthetic meeting states for the real compiled client. No provider traffic or user records.
export function reviewFixture(base, state) {
  const ready=state.mode==='confirmed', missing=state.mode==='unpublished', stale=state.mode==='stale';
  const batch={id:'q-batch',round:1,createdAt:base.updatedAt,reason:'柜台需要明确离线时能办哪些业务。',questions:[
    {id:'q-scope',title:'断网时，哪些业务仍可办理？',question:'借书与还书是否都需要在断网时保留？',sourceIds:['r1'],evidenceIds:['brief'],recommendation:'两项都保留，恢复连接后再汇总。'}]};
  const prior={...batch,id:'q-history',round:0,questions:[{...batch.questions[0],id:'q-old',title:'先在哪个柜台试用？'}],
    reply:{at:base.updatedAt,actor:'项目负责人',answers:[{questionId:'q-old',text:'先在一楼服务台试用。'}]}};
  if(state.answers)batch.reply={at:base.updatedAt,actor:'项目负责人',answers:state.answers};
  const waiting=state.mode==='pending'&&!state.answers,conditional=!ready;
  const issue=(id,title,impact,by,q,sid)=>({id,title,question:q,impact,kind:'human',sources:[{id:sid,author:by,criterion:q,evidenceIds:['brief']}]});
  const tasks=[{id:'T1',title:'借阅柜台工作流',owner:'开发',stage:'首期',objective:'登记借阅与归还',dependsOn:[],steps:['扫描书号','登记借阅'],artifacts:['借阅凭证'],acceptance:[{procedure:'断网后登记一本书',expected:'本地台账保留借阅记录。'}],state:conditional?'conditional':'ready',issueIds:['offline']}];
  return {...base,status:'complete',runHandoff:missing?undefined:ready?'confirmed':'trial',reportStale:stale,
    needsAdjudication:waiting,report:missing?undefined:base.report,reportOutcome:missing?undefined:ready?'converged':'unresolved',turns:[],
    adjudications:[prior,...(state.mode==='pending'?[batch]:[])],focused:{...base.focused,phase:'delivered',outcome:ready?'converged':'unresolved',
      evidence:[{id:'brief',kind:'human',label:'柜台试用反馈',excerpt:'联网不稳时，也要能继续办理借还。'}],openIssueIds:ready?[]:['offline'],
      issues:[issue('receipt','归还后显示回执','minor','体验负责人','归还后能看到明确结果吗？','r0'),issue('offline','断网借还的办理范围','blocking','交付负责人','确认断网时的办理范围。','r1')],
      investigations:[],checks:[{issueId:'receipt',by:'体验负责人',verdict:'addressed',explanation:'归还后即时显示回执。',taskIds:[]},
        {issueId:'offline',by:'交付负责人',verdict:ready?'addressed':'open',explanation:'核对柜台离线需求。',taskIds:['T1']}],plan:missing?undefined:{summary:'完善线下借阅服务。',tasks}}};
}

export async function reviewWorkspaceChecks({assert,ev,wait,go,set,shot,cdp,id,baseline,writes,errors,metrics,reviewState}){
 const key=async(name,code)=>{for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:name,code:name,windowsVirtualKeyCode:code,...(name==='Enter'&&type==='keyDown'?{text:'\r'}:{})});};
 const btn=label=>'[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+')';
 const anchor=label=>'[...document.querySelectorAll("a")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+')';
 const inMeeting=tag=>'location.pathname==="/meetings/'+id+'"&&new URLSearchParams(location.search).get("tab")==="'+tag+'"';
 const inReader='location.pathname==="/documents"&&new URLSearchParams(location.search).get("meeting")==="'+id+'"&&!!document.querySelector(".plan-reader")';
 const summary='!!document.querySelector("[data-review-summary]")';
 for(const [w,h] of [[1920,1080],[1280,800],[900,850],[390,844]]){
   await set(w,h);await go('review');await wait('document.querySelector(".studio-tabs [aria-selected=true]")?.innerText.includes("复核")');
   await shot('review-'+w);
   const r=await ev(`(()=>{const g=document.querySelector(".studio-tabs");const tabs=[...g.querySelectorAll("[role=tab]")];const right=tabs.at(-1).getBoundingClientRect().right;return {tabs:tabs.map(t=>t.textContent.split("（")[0]),columns:getComputedStyle(g).gridTemplateColumns,widths:tabs.map(t=>t.getBoundingClientRect().width),rightGap:g.getBoundingClientRect().right-right,viewport:document.documentElement.clientWidth,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,tabOverflow:g.scrollWidth-g.clientWidth};})()`);
   metrics['review'+w]=r;console.log('review',w,JSON.stringify(r));if(baseline)continue;
   assert.deepEqual(r.tabs,['分配角色','会议讨论','协作监控','复核与裁决']);assert.equal(r.columns.trim().split(/\s+/).length,4);
   assert(Math.max(...r.widths)-Math.min(...r.widths)<1);assert(r.rightGap<5);assert.equal(r.tabOverflow,0);assert.equal(r.overflow,0);
   assert.equal(await ev('!!document.querySelector("[aria-label=会议方案交付]")'),false);
   assert(await ev('document.querySelector("[data-review-evidence] summary").innerText.includes("断网借还")'));
   assert.equal(await ev('document.querySelector("[data-decision-history]").open'),false);
 }
 if(baseline){assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);return;}
 // Pending decisions allow a trial configuration only, even through an old delivery bookmark.
 await go('delivery');await wait(inReader);
 assert.equal(await ev('new URL('+anchor('用此规格试运行')+'.href).searchParams.get("docMode")'),'trial');
 assert.equal(await ev('!!document.querySelector("a[href*=\'docMode=confirmed\']")'),false);
 await ev(btn('任务与决策记录')+'.click()');await wait('document.querySelector(".plan-supporting-dialog")?.open');
 assert.equal(await ev('!!document.querySelector(".meeting-rehearsal")'),false);
 await key('Escape',27);await wait('!document.querySelector(".plan-supporting-dialog[open]")');
 assert.deepEqual(writes,[]);
 await set(1280,800);await go('adjudication');await wait(inMeeting('review')+'&&new URLSearchParams(location.search).get("section")==="decisions"');
 await wait('document.activeElement===document.querySelector("[data-review-decisions]")');
 // Read-only navigation, evidence disclosure and tab navigation never send a note or a decision.
 await ev('document.querySelector("[data-review-decisions] details.group summary").click()');
 assert(await ev('document.querySelector("[data-review-decisions] details.group").innerText.includes("柜台试用反馈")'));
 await ev('document.querySelector(".studio-tabs [aria-selected=true]").focus()');await key('Home',36);
 await wait('document.activeElement.innerText.includes("分配角色")');await key('End',35);await wait('document.activeElement.innerText.includes("复核与裁决")');
 await key('ArrowLeft',37);await wait('document.activeElement.innerText.includes("协作监控")');await key('ArrowRight',39);await wait(summary);
 await ev('document.querySelector("[data-decision-history] > summary").focus()');await key('Enter',13);await wait('document.querySelector("[data-decision-history]").open');
 await ev('document.querySelector("[data-decision-history] details summary").click()');assert(await ev('document.querySelector("[data-decision-history]").innerText.includes("先在一楼服务台")'));
 assert.equal(await ev('document.querySelector("[data-review-decisions] button[type=submit]").disabled'),true);
 await ev(btn('填入推荐')+'.click()');await wait('document.querySelector("#adjudication-q-scope").value.includes("两项都保留")');
 await ev('document.querySelectorAll(".studio-tabs button")[1].click()');await wait(inMeeting('discussion'));
 await ev('document.querySelectorAll(".studio-tabs button")[3].click()');await wait(summary);
 assert(await ev('document.querySelector("#adjudication-q-scope").value.includes("两项都保留")'));assert.deepEqual(writes,[]);
 await ev('document.querySelector("[data-review-decisions] button[type=submit]").click()');
 await wait('!document.querySelector("[data-review-decisions] form") && document.querySelector("[data-decision-history]").innerText.includes("2 轮")');
 assert.deepEqual(reviewState.answers,[{questionId:'q-scope',text:'两项都保留，恢复连接后再汇总。'}]);
 for(const mode of ['trial','confirmed','stale']){
   reviewState.mode=mode;await go('review');await wait(summary);await ev('document.querySelector("[data-review-plan]").click()');await wait(inReader);
   if(mode==='stale'){assert(await ev(btn('用此规格运行')+'.disabled'));assert.equal(await ev('!!document.querySelector("a[href*=docMode]")'),false);}
   else {
     const label=mode==='trial'?'用此规格试运行':'用此规格运行';assert.equal(await ev('new URL('+anchor(label)+'.href).searchParams.get("docMode")'),mode);
     assert.equal(await ev('new URL('+anchor(label)+'.href).searchParams.get("meeting")'),id);
     assert(await ev('new URL('+anchor(label)+'.href).searchParams.get("docHash").length===64'));
     await ev(btn('任务与决策记录')+'.click()');await wait('document.querySelector(".plan-supporting-dialog")?.open');
     assert(await ev('document.querySelector(".plan-supporting-dialog a[download]").pathname.endsWith("/'+id+'/handoff")'));
     assert(await ev('!!document.querySelector(".plan-supporting-dialog #meeting-task-T1")'));
     assert.equal(await ev('!!document.querySelector(".meeting-rehearsal")'),mode==='confirmed');
     if(mode==='confirmed'){await ev('document.querySelector("#meeting-task-T1 > button").click()');await wait('document.querySelector("#meeting-task-T1 > button").getAttribute("aria-expanded")==="true"');await shot('document-records-1280');}
     await key('Escape',27);await wait('!document.querySelector(".plan-supporting-dialog[open]")&&document.activeElement.textContent.includes("任务与决策记录")');
   }
   await ev('document.querySelector("[data-related-meeting]").click()');await wait(inMeeting('review')+'&&'+summary);
 }
 reviewState.mode='trial';for(const tab of ['delivery','plan']){await go(tab);await wait(inReader);}
 reviewState.mode='unpublished';for(const tab of ['delivery','plan']){await go(tab);await wait(inMeeting('review')+'&&'+summary);assert.equal(await ev('!!document.querySelector("[data-review-plan]")'),false);}
 await go('review&section=evidence');await wait('document.activeElement===document.querySelector("[data-review-evidence]")');
 assert.deepEqual(errors,[]);assert.deepEqual(writes,['/api/meetings/'+id+'/adjudicate']);
}