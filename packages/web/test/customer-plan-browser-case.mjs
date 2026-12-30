/** Only the TEST model transport is scripted. Both UI states use the same project inputs and localhost.
 * Run: node --import tsx packages/web/test/project-documents-browser.mjs --customer-plan [--baseline] */
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
export async function checkCustomerPlan({fixture,cdp,ev,button,wait,shot,until,output,profile,before,metrics}){
  const {origin,id,chairGoal,techMarker,receiptMarker}=fixture;
  const url=origin+'/documents?meeting='+encodeURIComponent(id);
  await cdp('Page.navigate',{url:origin+'/documents'});const listing='document.querySelector('+JSON.stringify('.docs-rows a[href="/documents?meeting='+id+'"]')+')';await wait('!!'+listing);await ev(listing+'.click()');await wait('!!document.querySelector(".plan-layout article h1")');
  const expr=s=>'document.querySelector('+JSON.stringify(s)+')';
  const scroll=async(sel)=>{await ev('(()=>{const e='+expr(sel)+',a=e.closest("article");a.scrollTop+=e.getBoundingClientRect().top-a.getBoundingClientRect().top-12;})()');};
  for(const [width,height] of [[1280,800],[390,844]]){
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await cdp('Page.navigate',{url});await wait(expr('.plan-layout article')+'?.innerText.includes('+JSON.stringify(chairGoal)+')');
    if(!before)await wait('!!'+expr('[data-customer-plan]'));
    const px=await ev('(()=>{const d=document.documentElement,a='+expr('.plan-layout article')+';return {window:d.scrollWidth-d.clientWidth,reader:a.scrollWidth-a.clientWidth}})()');
    assert.equal(px.window,0);assert.equal(px.reader,0);metrics['visual-'+width]=px;
    await shot('customer-plan-'+width);
    if(!before){
      assert.deepEqual(await ev('[...document.querySelectorAll(".brief-sequence>li strong")].map(x=>x.textContent)'),['查找图书','登记借出','查看到期日']);
      assert.equal(await ev('document.querySelector(".brief-sequence").tagName'),'OL');
      assert.equal(await ev('document.querySelectorAll(".brief-work-table tbody tr").length'),4);
      assert.equal(await ev('document.querySelectorAll(".brief-dag-task").length'),4);
      assert.deepEqual(await ev('[...document.querySelectorAll(".brief-work-table tbody tr:last-child .brief-inputs li small")].map(e=>e.textContent)'),['T1','T2']);
      await ev('document.querySelector(".brief-full-map summary").click()');assert(await ev('document.querySelector(".brief-dag-task:last-child")?.textContent'));await scroll('.brief-dag');await shot('enterprise-path-'+width);await ev('document.querySelector(".brief-full-map summary").click()');
      assert(await ev(expr('.brief-examples')+'?.textContent.includes("归还")'));assert(!await ev(expr('.plan-layout article')+'.innerText.includes('+JSON.stringify(techMarker)+')'));
      assert(!await ev(expr('.plan-layout article')+'.textContent.includes('+JSON.stringify(receiptMarker)+')'));
      await scroll('.brief-examples');await shot('customer-examples-'+width);
    }else{await scroll('.plan-roadmap');await shot('enterprise-path-'+width);}
  }
  if(before)return;
  await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await cdp('Page.navigate',{url});await wait('!!'+expr('[data-customer-plan]'));
  await wait('!!document.querySelector(".outline-toggle[aria-label*=实施计划与交付成果]")');
  if(await ev('document.querySelector(".outline-toggle[aria-label*=实施计划与交付成果]").getAttribute("aria-expanded")==="false"'))await ev('document.querySelector(".outline-toggle[aria-label*=实施计划与交付成果]").click()');
  const chapter='[...document.querySelectorAll(".outline-link")].find(a=>a.textContent.includes("交付物与责任角色"))';
  await wait('!!'+chapter);await ev(chapter+'.click()');await wait('document.querySelector(".outline-link[aria-current]")?.textContent.includes("交付物与责任角色")');
  await ev('(()=>{let e=document.querySelector(".brief-task-card");for(let p=e;p;p=p.parentElement){if(p instanceof HTMLDetailsElement)p.open=true;}})()');
  assert(await ev('document.querySelector(".brief-task-card[open]")?.innerText.includes("显示书架位置")'));
  const jump=await ev(expr('[data-related-meeting]')+'.getAttribute("href")');
  assert.equal(jump,'/meetings/'+encodeURIComponent(id)+'?tab=discussion');
  await scroll('.brief-examples');
  const pos=await ev(expr('.plan-layout article')+'.scrollTop');assert(pos>0);
  await ev(expr('[data-related-meeting]')+'.click()');await wait('location.pathname.endsWith('+JSON.stringify('/'+id)+')&&location.search.includes("tab=discussion")');
  const back='[...document.querySelectorAll("a")].find(a=>a.offsetWidth>0&&a.offsetHeight>0&&a.getAttribute("href")==='+JSON.stringify('/documents?meeting='+encodeURIComponent(id))+')';
  await wait('!!'+back);await ev(back+'.click()');await wait('!!'+expr('[data-customer-plan]'));
  try{await wait('Math.abs('+expr('.plan-layout article')+'.scrollTop-'+pos+')<=3');}catch(error){console.error('reader return',{expected:pos,got:await ev(expr('.plan-layout article')+'.scrollTop')});throw error;}metrics.roundTrip={sameMeeting:true,scrollRecovered:true};
  await ev(expr('.brief-terms summary')+'.click()');await wait(expr('.brief-terms[open]')+'?.innerText.includes("CSV")');assert(await ev(expr('.brief-terms[open] dd')+'?.innerText.includes("表格")'));
  await ev(expr('.brief-terms summary')+'.click()');
  // The end user downloads via their existing button, not a test-only blob builder.
  const dir=join(profile,'visual-downloads');await mkdir(dir);
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dir});await ev(button('下载阅读版')+'.click()');
  const file=join(dir,'project-plan-reader.html');const html=await until(()=>readFile(file,'utf8'),'visual offline export');
  assert(!html.includes(techMarker)&&!html.includes(receiptMarker)&&!html.includes('D:/demo')&&!html.includes('<script')&&!html.includes('<svg'));
  await writeFile(join(output,'customer-plan-reader.html'),html);
  await cdp('Page.navigate',{url:pathToFileURL(file).href});await wait('!!'+expr('main.brief-document .brief-sequence'));
  assert.equal(await ev('document.documentElement.lang'),'zh-CN');assert.equal(await ev('document.querySelectorAll("main.brief-document table.brief-work-table").length'),1);
  assert.deepEqual(await ev('[...document.querySelectorAll(".brief-offline-index a")].map(a=>document.querySelector(a.hash)?.textContent===a.textContent).filter(v=>!v)'),[]);
  const fragment=await ev('[...document.querySelectorAll(".brief-offline-index a")].find(a=>a.textContent.includes("交付物与责任角色"))?.hash');assert(fragment);
  await ev('[...document.querySelectorAll(".brief-offline-index a")].find(a=>a.hash==='+JSON.stringify(fragment)+').click()');
  await wait('location.hash==='+JSON.stringify(fragment));
  assert(await ev('document.querySelector(".brief-example").textContent.includes("归还")'));
  assert(await ev('document.querySelector(".brief-terms[open] dd")?.textContent.includes("表格")'));
  assert.equal(await ev('performance.getEntriesByType("resource").length'),0);
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});assert.equal(await ev('document.documentElement.scrollWidth-document.documentElement.clientWidth'),0);
  await cdp('Emulation.setEmulatedMedia',{media:'print'});assert(await ev('getComputedStyle(document.querySelector(".brief-copy")).display==="none"'));
  await cdp('Emulation.setEmulatedMedia',{media:''});metrics.offline={downloaded:true,processSteps:3,linkedResources:0,print:true};
  await cdp('Page.navigate',{url});await wait('!!'+expr('[data-customer-plan]'));await ev(button('源文')+'.click()');
  await wait(expr('.plan-layout article')+'?.innerText.includes('+JSON.stringify(techMarker)+')');assert(!await ev('!!'+expr('[data-customer-plan]')));
  assert.equal(new URL(await ev(expr('.reader-tools a[href^="/new?"]')+'.getAttribute("href")'),origin).searchParams.get('docHash'),fixture.sha);
  assert.equal(fixture.calls.length,fixture.initialCalls);assert.deepEqual(fixture.runIds(),fixture.initialRuns);assert.deepEqual(fixture.requests,[]);
  metrics.readOnly={modelCallsAfterOpening:0,newRuns:0,browserWrites:0,exactSpecDigest:true};
}
export async function oldBuildFactory(path){return path?(await import(pathToFileURL(resolve(path)).href)).buildApp:undefined;}
