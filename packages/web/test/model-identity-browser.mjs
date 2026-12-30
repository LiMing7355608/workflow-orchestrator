import assert from 'node:assert/strict';
import { opticsExpression, assertModelMarkOptics } from './model-mark-optics-browser.mjs';

// Same production meeting route, explicit ID fixtures only. These are not user meetings.
export async function modelIdentityChecks({set,go,ev,wait,shot,cdp,baseline,errors,writes,metrics}){
  const roles=[
    ['GPT-6 Luna','gpt','opencode-go/gpt-6-luna'],
    ['MiniMax M4','minimax','opencode-go/minimax-m4'],
    ['Muse Ember 1.1 Free','muse','opencode/muse-ember-1.1-free'],
    ['DeepSeek V4.1 Flash','deepseek','opencode-go/deepseek-v4.1-flash'],
    ['opencode-go/flash','unknown','opencode-go/flash'],
  ];
  const inspect=(kind)=>ev(`(()=>{
    const root=kind=>kind==='roles'?[...document.querySelectorAll('.meeting-setup .meeting-member')]:
      [...document.querySelectorAll('.galaxy-member[data-member]')];
    const rgb=css=>(css.match(/[\\d.]+/g)||[]).slice(0,3).map(Number);
    const lum=css=>rgb(css).map(n=>{const x=n/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4})
      .reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
    const read=e=>{
      const mark=e.querySelector('.model-mark'),name=e.querySelector('.model-display'),color=mark&&getComputedStyle(mark);
      const img=mark?.querySelector('img'),cli=e.querySelector('.client-source-mark img'),profession=e.querySelector('.meeting-role-mark');
      const box=mark?.getBoundingClientRect(),art=img?.getBoundingClientRect();
      const centerError=box&&art?Math.hypot((box.left+box.width/2)-(art.left+art.width/2),(box.top+box.height/2)-(art.top+art.height/2)):null;
      const contrast=color?(Math.max(lum(color.color),lum(color.backgroundColor))+.05)/(Math.min(lum(color.color),lum(color.backgroundColor))+.05):null;
      return {name:name?.firstChild?.textContent??e.querySelector('.route-model,.meeting-seat-model')?.textContent,
        raw:name?.title,family:mark?.dataset.modelFamily,artwork:mark?.dataset.modelMark,src:img?.getAttribute('src'),loaded:!!img?.complete&&img.naturalWidth>0,clientSrc:cli?.getAttribute('src'),clientLoaded:!!cli?.complete&&cli.naturalWidth>0,clientSize:cli?.getBoundingClientRect().width,color:color?.color,tint:color?.backgroundColor,contrast,
        centerError,role:profession?.dataset.memberRole,watermark:mark?.classList.contains('model-mark-watermark'),variant:mark?.dataset.modelVariant,visibleName:name?.getBoundingClientRect().width,client:e.querySelector('.meeting-seat-client,.galaxy-source')?.textContent,
        text:e.textContent};
    };
    return {overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),cards:root(${JSON.stringify(kind)}).map(read),
      hub:document.querySelector('.galaxy-hub')?read(document.querySelector('.galaxy-hub')):undefined,
      contacts:[...document.querySelectorAll('.relay-contact')].map(read),
      cloud:!!document.querySelector('[data-lop-trigger] [data-lop-outline]')};
  })()`);
  for(const [width,height] of [[1920,1080],[1280,800],[390,844]]){
    await set(width,height);
    await go('roles');await wait('document.querySelectorAll(".meeting-setup .meeting-member").length===6');
    if(!baseline) await wait('Array.from(document.querySelectorAll(".meeting-setup .model-mark img")).length===5 && Array.from(document.querySelectorAll(".meeting-setup .model-mark img")).every(e=>e.complete&&e.naturalWidth>0)');
    if(!baseline) await wait('Array.from(document.querySelectorAll(".meeting-setup .client-source-mark img")).length===6 && Array.from(document.querySelectorAll(".meeting-setup .client-source-mark img")).every(e=>e.complete&&e.naturalWidth>0)');
    const roster=await inspect('roles'); metrics['modelRoles'+width]=roster;await shot('identity-roles-'+width);
    assert.equal(roster.overflow,0); assert(roster.cloud);
    if(!baseline){
      const optics=await ev(opticsExpression('.meeting-setup .meeting-member .model-mark'));
      assertModelMarkOptics(optics);
      metrics['modelRoleOptics'+width]={overflow:0,cards:optics};
      if(width===1920){
        const all=await ev(opticsExpression('.model-mark',true));
        assert.equal(all.length,13);assertModelMarkOptics(all);
        metrics.modelCatalogueOptics={overflow:0,cards:all};
      }
      assert.equal(roster.cards[0].name,'GPT-6.2 Astra');
      assert.equal(roster.cards[0].family,'gpt');
      assert.deepEqual(roster.cards.map(c=>c.artwork),['official-family','official-family','official-manufacturer','official-manufacturer','official-family','local-identifier']);
      assert(roster.cards.slice(0,5).every(c=>c.loaded));
      assert(roster.cards.every(c=>c.clientLoaded&&c.clientSrc==='/logos/opencode.svg'&&c.clientSize<=15));
      assert.equal(roster.cards[0].src,'/model-marks/openai-blossom-white.svg');
      assert.equal(roster.cards[1].src,'/model-marks/openai-blossom-white.svg');
      assert.equal(roster.cards[0].tint,'rgb(48, 49, 54)');
      assert.equal(roster.cards[1].tint,'rgb(48, 49, 54)');
      assert(roster.cards.slice(0,2).every(c=>c.centerError<.5),'white Blossom visibly centered in each charcoal tile');
      assert.equal(roster.cards[2].src,'/model-marks/minimax-models-profile.jpg');
      assert.equal(roster.cards[3].src,'/model-marks/meta-models-profile.png');
      for(const [i,[name,family,raw]] of roles.entries()){
        const card=roster.cards[i+1];
        assert.equal(card.name,name);assert.equal(card.family,family);
        assert(card.raw.includes(raw));
        assert(card.client.includes('OpenCode'));
      }
      assert.equal(new Set(roster.cards.slice(1,5).map(x=>x.tint)).size,4);
      assert(roster.cards.every(x=>x.contrast>4.5 && x.visibleName>30));
      assert(await ev('document.querySelector(".meeting-seat-model [data-model-family=deepseek] img")?.complete && document.querySelector(".meeting-seat-model [data-model-family=deepseek] img")?.naturalWidth>0'));
      await ev('document.querySelectorAll(".meeting-setup .meeting-seat-task")[3].open=true');
      assert(await ev('document.querySelector(".meeting-seat-task[open] .model-raw-id code").innerText==="opencode/muse-ember-1.1-free"'));
    }
    await go('flow');await wait('document.querySelectorAll(".galaxy-member[data-member]").length===5');
    // Wait for the measured orbit layout to settle; model styles are tested independently of animations.
    if(!baseline) await wait('Array.from(document.querySelectorAll(".galaxy-member[data-member]")).slice(0,4).every(e=>{const i=e.querySelector(".model-mark img");return i?.complete&&i.naturalWidth>0})');
    if(!baseline) await wait('Array.from(document.querySelectorAll(".meeting-galaxy .client-source-mark img")).length>5 && Array.from(document.querySelectorAll(".meeting-galaxy .client-source-mark img")).every(e=>e.complete&&e.naturalWidth>0)');
    const relay=await inspect('relay');metrics['modelRelay'+width]=relay;await shot('identity-relay-'+width);
    assert.equal(relay.overflow,0);assert(relay.cloud);
    if(!baseline){
      const optics=await ev(opticsExpression('.galaxy-member[data-member] .model-mark'));
      assertModelMarkOptics(optics);
      metrics['modelRelayOptics'+width]={overflow:0,cards:optics};
      assert.equal(relay.hub.name,'GPT-6.2 Astra');assert.equal(relay.hub.family,'gpt');
      assert.equal(relay.hub.artwork,'official-family');
      assert.equal(relay.hub.src,'/model-marks/openai-blossom-white.svg');
      assert(relay.hub.centerError<.5 && relay.cards[0].centerError<.5,'centered Blossom on relay hub and worker');
      assert.deepEqual(relay.cards.map(c=>c.artwork),['official-family','official-manufacturer','official-manufacturer','official-family','local-identifier']);
      assert(relay.cards.slice(0,4).every(c=>c.loaded));
      assert(relay.hub.clientLoaded&&relay.hub.clientSrc==='/logos/opencode.svg');
      assert(relay.cards.every(c=>c.clientLoaded&&c.clientSrc==='/logos/opencode.svg'&&c.clientSize<=15));
      assert.equal(relay.contacts.length,0);
      assert.equal(relay.hub.role,roster.cards[0].role);
      assert(relay.hub.watermark&&relay.cards.every(c=>c.watermark&&c.variant==='watermark')&&relay.hub.variant==='watermark');
      assert.deepEqual(relay.cards.map(c=>c.role),roster.cards.slice(1).map(c=>c.role),'same foreground profession as allocation');
      for(const [i,[name,family,raw]] of roles.entries()){
        assert.equal(relay.cards[i].name,name);assert.equal(relay.cards[i].family,family);
        assert(relay.cards[i].raw.includes(raw));assert(relay.cards[i].client.includes('OpenCode'));
      }
      assert(relay.cards.every(x=>x.contrast>4.5));
      // Keyboard selection keeps the underlying task path connected. Not a model call.
      await ev('document.querySelector(".galaxy-stage").focus()');
      for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:'End',code:'End',windowsVirtualKeyCode:35});
      await wait('document.querySelector(".galaxy-member[data-selected=true] .model-display")?.firstChild?.textContent==="opencode-go/flash"');
    }
  }
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  console.log('Model identity browser:',Object.fromEntries(Object.entries(metrics).map(([k,v])=>[k,{overflow:v.overflow,marks:v.cards.map(c=>c.family),minimumContrast:Math.min(...v.cards.map(c=>c.contrast??0))}])));
}
