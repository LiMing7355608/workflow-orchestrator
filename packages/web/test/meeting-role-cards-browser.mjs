import assert from 'node:assert/strict';

// Exercises the real role-allocation route using the local fixture served by meeting-layout-browser.mjs.
// No user meetings, external services or live model requests are involved.
export async function checkRoleColorCards({ set, go, ev, wait, shot, cdp, baseline, errors, writes, metrics }) {
  const kinds = ['host', 'architecture', 'product', 'operations', 'risk', 'verification'];
  const inspect = () => ev(`(()=>{
    const capture=(selector,el)=>el.querySelector(selector), cards=[...document.querySelectorAll('.meeting-setup .meeting-member')];
    const rgb=css=>(css.match(/[\\d.]+/g)||[]).slice(0,3).map(Number);
    const lum=css=>rgb(css).map(n=>{const x=n/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4})
      .reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
    return { overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),
      first:Math.round(cards[0].getBoundingClientRect().top),
      rows:cards.map(card=>{
        const mark=capture('[data-member-role]',card), head=capture('.meeting-seat-select',card), name=capture('strong',head),
          state=capture('[data-member-state]',card), receipt=capture('.meeting-seat-model',card);
        const icon=getComputedStyle(mark), ink=lum(icon.color), base=lum(icon.backgroundColor), rect=el=>el.getBoundingClientRect();
        return {role:name.textContent, kind:mark.dataset.memberRole, surfaceKind:card.dataset.meetingProfession,
          ink:icon.color,tint:icon.backgroundColor, contrast:(Math.max(ink,base)+.05)/(Math.min(ink,base)+.05),
          model:receipt.textContent, status:state.textContent, state:state.dataset.memberState,
          fits:rect(mark).right<=rect(name).left+1 && rect(mark).top>=rect(head).top && rect(mark).bottom<=rect(head).bottom,
          panelPaint:getComputedStyle(card).backgroundImage, y:Math.round(rect(card).top), height:Math.round(rect(card).height)};
      })};
  })()`);
  for(const [width,height] of [[1920,1080],[1280,800],[390,844]]){
    await set(width,height); await go('roles'); await wait('document.querySelectorAll(".meeting-setup .meeting-member").length===6');
    await ev('document.fonts.ready.then(()=>true)'); await shot('role-cards-'+width);
    const result=await inspect(); metrics['roles'+width]=result;
    assert.equal(result.overflow,0); assert(result.rows.every(row=>row.fits&&row.model&&row.status));
    if(!baseline) {
      assert.deepEqual(result.rows.map(row=>row.kind),kinds);
      assert.deepEqual(result.rows.map(row=>row.surfaceKind),kinds);
      // Six different roles, including architecture and operations on the same client. Status uses its own receipt.
      assert.equal(new Set(result.rows.map(row=>row.tint)).size,6);
      assert.equal(new Set(result.rows.map(row=>row.panelPaint)).size,6);
      assert(result.rows.every(row=>row.contrast>=4.5), JSON.stringify(result.rows));
      assert.equal(result.rows.filter(row=>row.state==='completed').length,4);
      assert.equal(result.rows.filter(row=>row.state==='reviewing').length,1);
      assert(await ev('!!document.querySelector("[data-lop-trigger] [data-lop-outline]")'));
      // The roles page remains a useful route into the named role's actual discussion.
      await ev('document.querySelectorAll(".meeting-setup .meeting-seat-select")[1].click()');
      await wait('document.querySelector(".meeting-workspace")?.dataset.view==="discussion" && document.querySelector(".meeting-chat-heading h2")?.innerText.includes("离线部署架构师")');
      await go('roles');await wait('!!document.querySelector(".meeting-setup .meeting-seat-task")');
      await ev('document.querySelector(".meeting-setup .meeting-seat-task summary").focus()');
      for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:' ',code:'Space',windowsVirtualKeyCode:32,...(type==='keyDown'?{text:' '}:{})});
      await wait('!!document.querySelector(".meeting-setup .meeting-seat-task[open]")');
    }
  }
  if(!baseline){
    await cdp('Emulation.setEmulatedMedia',{media:'screen',features:[{name:'forced-colors',value:'active'}]});
    const high=await inspect(); assert(high.rows.every(row=>row.fits&&row.status&&row.contrast>=4.5));
    assert(high.rows.every(row=>row.panelPaint==='none'));
    await cdp('Emulation.setEmulatedMedia',{features:[]});
    // Start with the user's production navigation. Typing an unassigned role updates
    // the preview; cancel must not save a meeting, change an account or call a model.
    await set(1280,800);
    await cdp('Page.navigate',{url:(await ev('location.origin'))+'/meetings'});
    const byText=(selector,text)=>'[...document.querySelectorAll('+JSON.stringify(selector)+')].find(el=>el.textContent.trim()==='+JSON.stringify(text)+')';
    const activate=async(selector,text)=>{const expr=byText(selector,text);await wait('!!('+expr+')');await ev('('+expr+').click()');};
    await activate('button','新建会议');
    await activate('.meeting-compose button','添加角色');
    const roleField='.meeting-compose-role input[placeholder="例如 产品经理"]', chip='.meeting-compose-role [data-member-role]';
    const setName=async(name,key)=>{
      await ev('(()=>{const input=document.querySelector('+JSON.stringify(roleField)+');input.focus();input.select()})()');
      await cdp('Input.insertText',{text:name});
      await wait('document.querySelector(".meeting-compose-role")?.dataset.meetingProfession==='+JSON.stringify(key));
      assert.equal(await ev('document.querySelector('+JSON.stringify(chip)+').dataset.memberRole'),key);
      return ev('getComputedStyle(document.querySelector('+JSON.stringify(chip)+')).backgroundColor');
    };
    const architect=await setName('离线部署架构师','architecture'), ops=await setName('离线交付与运维工程师','operations');
    assert.notEqual(architect,ops);
    const neutral=await setName('自定义顾问','general');assert.notEqual(ops,neutral);
    await activate('.meeting-compose button','取消');
    await wait('!document.querySelector(".meeting-compose") && !!document.querySelector("[aria-label=会议记录]")');

  }
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  console.log('Role allocation:',Object.fromEntries(Object.entries(metrics).map(([k,v])=>[k,{overflow:v.overflow,roles:v.rows.length,tints:new Set(v.rows.map(r=>r.tint)).size,contrast:Math.min(...v.rows.map(r=>r.contrast)).toFixed(2)}])));
}
