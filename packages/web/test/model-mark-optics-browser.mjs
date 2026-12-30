import assert from 'node:assert/strict';

// Real browser canvas measurement: the source logo's visible ink, scaled
// exactly as the current computed image box, rather than its transparent
// canvas or an opaque manufacturer-profile background.
const catalogue = [
  ['gpt','official-family','openai-blossom-white.svg'],
  ['minimax','official-manufacturer','minimax-models-profile.jpg'],
  ['muse','official-manufacturer','meta-models-profile.png'],
  ['deepseek','official-family','deepseek-official-icon.svg'],
  ['claude','official-family','claude-official-spark.svg'],
  ['gemini','official-family','gemini-official-brand.svg'],
  ['kimi','official-family','kimi-official-k-light.svg'],
  ['qwen','official-family','qwen-official-icon.svg'],
  ['glm','official-family','glm-official-logo.svg'],
  ['grok','official-family','grok-official-product-icon.png'],
  ['hy','official-family','hy-official-logo.svg'],
  ['mistral','official-family','mistral-official-gradient-icon.png'],
  ['llama','official-manufacturer','meta-models-profile.png']
];

async function inspectOptics(selector, fixtures) {
  let temporary;
  // Exercise all verified assets with the production CSS even when not
  // present in the current fixture's actual roster. No calls are made.
  if (fixtures) {
    temporary = document.createElement('div');
    temporary.style.cssText = 'position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none';
    for (const [family, kind, file] of fixtures) {
      const mark = document.createElement('span');
      mark.className = 'model-mark';
      mark.dataset.modelFamily = family;
      mark.dataset.modelMark = kind;
      const image = document.createElement('img');
      image.className = 'model-family-logo';
      image.src = '/model-marks/' + file;
      image.alt = '';
      mark.append(image);
      temporary.append(mark);
    }
    document.body.append(temporary);
  }
  try {
    const marks = [...(temporary || document).querySelectorAll(selector)];
    const imageElements = marks.map(mark => mark.querySelector('.model-family-logo')).filter(Boolean);
    await Promise.all(imageElements.map(image => image.decode()));
    const round = x => +x.toFixed(4);
    return marks.map(mark => {
      const image = mark.querySelector('.model-family-logo');
      const family = mark.dataset.modelFamily;
      const style = getComputedStyle(mark);
      const width = parseFloat(style.width);
      const height = parseFloat(style.height);
      const innerW = mark.clientWidth;
      const innerH = mark.clientHeight;
      const radius = parseFloat(style.borderTopLeftRadius);
      const border = parseFloat(style.borderLeftWidth);
      const base = { family, width, height, radius, clipping: style.overflow, innerW, innerH };
      if (!image) return {...base, fallback: !!mark.querySelector('.model-mark-fallback')};
      const imgStyle = getComputedStyle(image);
      const inner = 256, size = inner * 2;
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const ctx = c.getContext('2d', {willReadFrequently:true});
      const targetW = parseFloat(imgStyle.width) / innerW * inner;
      const targetH = parseFloat(imgStyle.height) / innerH * inner;
      const scale = Math.min(targetW/image.naturalWidth, targetH/image.naturalHeight);
      const drawW = image.naturalWidth*scale, drawH = image.naturalHeight*scale;
      ctx.drawImage(image, (size-drawW)/2, (size-drawH)/2, drawW, drawH);
      const pixels = ctx.getImageData(0,0,size,size).data;
      let x0=size,y0=size,x1=-1,y1=-1,count=0,clipped=0,white=0,opaque=0;
      const R = Math.max(0, (radius-border)/innerW*inner);
      const half = inner/2;
      for(let y=0;y<size;y++) for(let x=0;x<size;x++){
        const p=(y*size+x)*4;
        const r=pixels[p],g=pixels[p+1],b=pixels[p+2],a=pixels[p+3];
        let ink=a>40;
        // These two original opaque profile backgrounds are not ink.
        if(family==='minimax'||family==='grok') ink=a>40&&r>210&&g>210&&b>210;
        if(family==='muse'||family==='llama') ink=a>40&&b>150&&b-r>65&&b-g>35;
        if(!ink) continue;
        count++;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
        // Simulate the common rounded inner frame. Transparent/blank canvas
        // may extend outside it; no part of the actual official glyph may.
        const px=Math.abs(x+.5-size/2),py=Math.abs(y+.5-size/2);
        if(px>half||py>half||(px>half-R&&py>half-R&&Math.hypot(px-(half-R),py-(half-R))>R)) clipped++;
        if(a>180){opaque++;if(r>=248&&g>=248&&b>=248)white++;}
      }
      const inkX=(x1+1-x0)/inner, inkY=(y1+1-y0)/inner;
      return {...base, source:image.getAttribute('src'),contain:imgStyle.objectFit,
        inkX:round(inkX),inkY:round(inkY),maxInk:round(Math.max(inkX,inkY)),
        centerOffset:round(Math.hypot((x0+x1+1)/2-size/2,(y0+y1+1)/2-size/2)/inner),
        clipped, inkArea:round(count/((x1+1-x0)*(y1+1-y0))),
        whiteShare:round(white/Math.max(1,opaque))
      };
    });
  } finally { temporary?.remove(); }
}

export const opticsExpression = (selector, fullCatalogue = false) =>
  '('+inspectOptics.toString()+')('+JSON.stringify(selector)+','+JSON.stringify(fullCatalogue ? catalogue : null)+')';

export function assertModelMarkOptics(marks, {uniform=true}={}) {
  assert(marks.length>0,'model marks measured from real production CSS');
  for (const mark of marks) {
    assert.equal(mark.width, mark.height, 'square model frame');
    assert(Math.abs(mark.radius/mark.width-.26)<.01,'one proportional radius on every density');
    assert.equal(mark.clipping,'hidden','artwork confined to true common rounded frame');
    if(!mark.source) { assert(mark.fallback,'unidentified model still has a local fallback');continue; }
    assert.equal(mark.contain,'contain','original proportions preserved');
    assert(mark.maxInk>=.72&&mark.maxInk<=.79, 'comparable optical longest visible span: '+JSON.stringify(mark));
    assert(mark.centerOffset<.032,'optical ink center balanced');
    assert.equal(mark.clipped,0,'no recognizable artwork clipped by rounded frame');
    if(mark.family==='gpt'){
      assert.equal(mark.source,'/model-marks/openai-blossom-white.svg');
      assert(mark.whiteShare>.995&&mark.inkArea<.45&&mark.inkArea>.30,
        'original pure white hollow knot with substantial transparent negative space; no baked tile or arrow');
    }
  }
  if(uniform) assert.equal(new Set(marks.map(mark=>mark.width)).size,1,'identical nominal external model frame in the same surface');
}