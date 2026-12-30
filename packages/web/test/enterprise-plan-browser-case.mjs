/** Real local meeting fixture, complete project hierarchy, no external model or foreground UI. */
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
export async function checkEnterprisePlan({fixture,cdp,ev,button,wait,shot,until,output,profile,before,metrics}){
 const {origin,id,chairGoal,sha,techMarker,receiptMarker}=fixture,url=origin+'/documents?meeting='+id;
 const q=s=>'document.querySelector('+JSON.stringify(s)+')',article=q('.plan-layout article');
 const go=async()=>{await cdp('Page.navigate',{url});await wait(article+'?.innerText.includes('+JSON.stringify(chairGoal)+')');};
 const dimension=async()=>ev('(()=>{const d=document.documentElement,a='+article+',aside='+q('.plan-layout aside')+';return {window:d.scrollWidth-d.clientWidth,reader:a.scrollWidth-a.clientWidth,body:a.clientWidth,outline:aside?.clientWidth||0}})()');
 const count=async()=>ev('(()=>{const a='+article+',d=a.querySelector(".brief-document");return {visibleCharacters:a.innerText.replace(/\\s/gu,"").length,scrollHeight:a.scrollHeight,tables:[...d.querySelectorAll("table")].filter(t=>t.offsetHeight>0&&!t.closest("details:not([open])")).length,headings:d.querySelectorAll("h2,h3,h4,h5").length}})()');
 const scroll=async sel=>ev('(()=>{const e='+q(sel)+',a='+article+';if(e)a.scrollTop+=e.getBoundingClientRect().top-a.getBoundingClientRect().top-13;})()');
 await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});await go();
 metrics.reading=await count();await shot('outline-home');
 if(before){metrics.outline=await ev('[...document.querySelectorAll(".outline-link")].map(a=>a.textContent)');return;}
 const labels=await ev('[...document.querySelectorAll(".brief-chapter")].map(h=>h.textContent)');metrics.chapters=labels;
 for(const k of ['用户角色与功能需求','前端页面与交互','后端服务与业务规则','数据设计与管理','接口与系统集成','实施计划与交付成果','质量验收与上线交接'])assert(labels.some(s=>s.includes(k)),k);
 assert.equal(await ev('document.querySelectorAll(".brief-task-card").length'),8);
 assert.equal(await ev('document.querySelectorAll(".brief-verification tbody tr").length'),fixture.room.humanBrief.visual.enterprise.taskDetails.reduce((n,t)=>n+t.acceptance.length,0));
 assert.equal(await ev('document.querySelectorAll(".brief-project-group[open]").length'),0);
 assert(await ev('document.querySelector(".brief-decision-item")?.innerText.includes("允许借阅多少天")'));
 assert(!await ev(article+'.textContent.includes('+JSON.stringify(receiptMarker)+')'));assert(!await ev(article+'.textContent.includes('+JSON.stringify(techMarker)+')'));
 // Deep headings are actual project-specific links. Expand the user, frontend and backend TOC branches,
 // then click a hidden module; native implementation must reveal its disclosure chain before scrolling.
 const link=text=>'[...document.querySelectorAll(".outline-link")].find(a=>a.textContent.trim().replace(/^\\d+(?:\\.\\d+)*\\s*/,"")==='+JSON.stringify(text)+')';
 const expand=async text=>{const b='[...document.querySelectorAll(".outline-toggle")].find(a=>a.getAttribute("aria-label")?.includes('+JSON.stringify(text)+'))';await wait('!!'+b);if(await ev(b+'.getAttribute("aria-expanded")==="false"'))await ev(b+'.click()');};
 await expand('用户角色与业务模块');await expand('业务功能与范围');await expand('后端业务规则层');
 await wait('!!'+link('读者检索页'));await shot('outline-expanded');
 const visit=async(text,expected)=>{const entry=link(text);await wait('!!'+entry);await ev(entry+'.click()');await wait('document.querySelector(".outline-link[aria-current]")?.textContent.includes('+JSON.stringify(text)+')');assert(await ev(article+'.innerText.includes('+JSON.stringify(expected)+')'));};
 await visit('读者检索页','空结果提供修改关键词提示');await shot('frontend-page');
 await visit('后端业务规则层','不依赖网络服务器');await shot('backend-service');
 await visit('本地数据层','共同数据来源');await shot('data-module');
 await expand('用户角色与业务模块');await visit('读者','按书名或作者检索');await shot('user-role');
 await scroll('.brief-summary-table');await shot('delivery');
 // Complete expansion and collapse are reversible; no run or machine-file mutation.
 await ev(button('展开/收起明细')+'.click()');assert.equal(await ev('document.querySelectorAll(".brief-task-card[open]").length'),8);
 await ev(button('展开/收起明细')+'.click()');assert.equal(await ev('document.querySelectorAll(".brief-task-card[open]").length'),0);
 // Preserve the existing adjustable directory, pointer and keyboard interactions.
 const sep=q('.outline-resize'),box=async()=>ev('(()=>{const r='+sep+'.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()');
 const old=await dimension(),p=await box();await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x-115,y:p.y,buttons:1,button:'left'});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x-115,y:p.y,button:'left',clickCount:1});
 await wait(sep+'?.getAttribute("aria-valuenow")>350');const wider=await dimension();assert(wider.outline>old.outline+90);
 await ev(sep+'.focus()');await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39,nativeVirtualKeyCode:39});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39,nativeVirtualKeyCode:39});
 const w=Number(await ev(sep+'?.getAttribute("aria-valuenow")'));await go();await wait(sep+'?.getAttribute("aria-valuenow")==='+JSON.stringify(String(w)));metrics.resize={before:old,wider,persisted:true};
 for(const [width,height] of [[900,760],[390,844]]){await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await go();const sizes=await dimension();assert.equal(sizes.window,0);assert.equal(sizes.reader,0);
 if(width===390){await ev(button('目录')+'.click()');await wait('!!'+sep);const pt=await box(),n=Number(await ev(sep+'.getAttribute("aria-valuenow")'));await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:pt.x,y:pt.y}]});await cdp('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:pt.x+55,y:pt.y}]});await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await wait(sep+'?.getAttribute("aria-valuenow")<'+n);await shot('outline-mobile');metrics.touch=true;}metrics['size-'+width]=sizes;}
 await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});await go();
 const dir=join(profile,'full-spec');await mkdir(dir);await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dir});await ev(button('下载阅读版')+'.click()');
 const path=join(dir,'project-plan-reader.html'),html=await until(()=>readFile(path,'utf8'),'complete chapter export');
 assert(!html.includes(techMarker)&&!html.includes(receiptMarker)&&!html.includes('<script')&&!html.includes('<svg'));
 await writeFile(join(output,'Enterprise-Plan-Hierarchy.html'),html);
 assert.equal(new URL(await ev(q('.reader-tools a[href^="/new?"]')+'.getAttribute("href")'),origin).searchParams.get('docHash'),sha);
 await cdp('Page.navigate',{url:pathToFileURL(path).href});await wait('!!document.querySelector("main .brief-project-module")');
 const links=await ev('[...document.querySelectorAll(".brief-offline-index a")].map(a=>!!document.querySelector(a.hash))');assert(links.length>30&&links.every(Boolean));assert.equal(await ev('performance.getEntriesByType("resource").length'),0);
 await cdp('Emulation.setEmulatedMedia',{media:'print'});
 const print=async name=>{const pdf=Buffer.from((await cdp('Page.printToPDF',{printBackground:true,preferCSSPageSize:true,paperWidth:8.27,paperHeight:11.69})).data,'base64');assert(pdf.subarray(0,4).equals(Buffer.from('%PDF')));await writeFile(join(output,name),pdf);};
 await print('Enterprise-Plan-Reading.pdf');
 await cdp('Emulation.setEmulatedMedia',{media:''});
 const hiddenAnchor='[...document.querySelectorAll(".brief-offline-index a")].find(a=>a.textContent.includes("后端业务规则层")&&!a.textContent.includes("后端服务"))';
 await wait('!!'+hiddenAnchor);const hash=await ev(hiddenAnchor+'.hash');await ev(hiddenAnchor+'.click()');await wait('location.hash==='+JSON.stringify(hash));await wait('document.querySelector('+JSON.stringify(hash)+').closest("details").open');assert(await ev('document.querySelector('+JSON.stringify(hash)+').closest(".brief-project-group").open'));
 await ev('[...document.querySelectorAll("main details")].filter(d=>!d.classList.contains("brief-copy")).forEach(d=>d.open=true)');
 assert.equal(await ev('document.querySelectorAll("main .brief-task-card[open]").length'),8);
 await cdp('Emulation.setEmulatedMedia',{media:'print'});await print('Enterprise-Plan-Complete.pdf');
 assert.equal(fixture.calls.length,fixture.initialCalls);assert.deepEqual(fixture.runIds(),fixture.initialRuns);assert.deepEqual(fixture.requests,[]);
 metrics.offline={anchors:links.length,hiddenAnchorRevealed:true,externalResources:0,modelCalls:0,newRuns:0,sourceHashMatched:true,allTaskPanels:8};
}
