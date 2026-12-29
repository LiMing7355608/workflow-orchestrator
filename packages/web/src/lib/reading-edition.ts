import visualStyles from '../components/meetings/customer-plan.css?inline';

/** Downloads only the visible document, never app chrome, local paths, conversations or live embeds.
 * Copy semantic elements from our Markdown renderer, not arbitrary producer-supplied HTML. */
const allowed = new Set('h1 h2 h3 h4 h5 h6 p ul ol li blockquote table thead tbody tr th td strong em del pre code hr br a'.split(' '));
const visualTags=new Set('div span figure figcaption header section footer caption dl dt dd details summary'.split(' '));
// These classes belong to the renderer. Never copy producer-supplied style, SVG, data,
// event handlers or arbitrary accessibility attributes into a downloadable document.
const visualClass=new Set('brief-document brief-cover brief-kicker brief-kicker-rule brief-dot brief-deck brief-notices brief-open brief-more brief-limits brief-terms brief-section brief-heading brief-mark brief-mark-flow brief-mark-scope brief-mark-sample brief-mark-stage brief-mark-output brief-outputs brief-figure brief-flow brief-sequence brief-scenarios brief-number brief-scene-dot brief-table brief-topic brief-tag brief-planned brief-excluded brief-confirmed brief-pending brief-verify brief-note brief-examples brief-example brief-example-label brief-condition brief-stages brief-source brief-copy'.split(' '));
const printStyle = [
  'html{color:#203043;background:#f3f6f8;font:16px/1.8 system-ui,"Microsoft YaHei",sans-serif}',
  'body{max-width:46rem;margin:2rem auto;padding:clamp(1rem,5vw,3.5rem);background:white;border:1px solid #dce3e9;border-radius:12px;overflow-wrap:anywhere}',
  'h1,h2,h3{line-height:1.4}h1{font-size:1.8rem}h2{margin-top:2rem;border-bottom:1px solid #e0e6ea;padding-bottom:.35rem}h3{font-size:1.1rem}',
  'blockquote{border-left:3px solid #5387aa;padding:.5rem 1rem;margin:1rem 0;background:#f0f5f8}li+li{margin-top:.25em}a{color:#22598b}',
  'table{width:100%;border-collapse:collapse}th,td{border:1px solid #d8e1e6;padding:.35rem .65rem;text-align:left}th,pre{background:#edf2f5}',
  'pre{padding:.75rem;white-space:pre-wrap}small{color:#576a79}h1,h2,h3,h4{break-after:avoid}',
  '@media print{html,body{background:white}body{margin:0;max-width:none;border:0;padding:0}thead{display:table-header-group}tr{break-inside:avoid}}@page{margin:18mm}',
].join('\n');
export function readingEdition(body: Element, title: string, status?: string): Blob {
  const doc = document.implementation.createHTMLDocument(title);
  const visual=body.matches('.brief-document[data-customer-plan]');
  doc.documentElement.lang = 'zh-CN';
  const charset = doc.createElement('meta'); charset.setAttribute('charset','utf-8'); doc.head.prepend(charset);
  const csp = doc.createElement('meta'); csp.httpEquiv='Content-Security-Policy'; csp.content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"; doc.head.append(csp);
  const viewport=doc.createElement('meta');viewport.name='viewport';viewport.content='width=device-width, initial-scale=1';doc.head.append(viewport);
  const style = doc.createElement('style'); style.textContent=visual?printStyle+'\nbody{max-width:58rem}.brief-document h2{border-bottom:0;padding-bottom:0}.brief-document ol li+li,.brief-document ul li+li{margin-top:0}\n'+visualStyles:printStyle; doc.head.append(style);
  const append = (n: Node, parent: ParentNode) => {
    if(n.nodeType===Node.TEXT_NODE){parent.append(doc.createTextNode(n.textContent??''));return;}
    if(!(n instanceof Element))return;
    const tag=n.localName;
    if(['script','style','iframe','object','embed','img','svg','form','button'].includes(tag))return;
    const el=allowed.has(tag)||(visual&&visualTags.has(tag))?doc.createElement(tag):null;
    if(el){
      if(tag==='a'){const href=n.getAttribute('href');if(href && /^(https?:\/\/|mailto:)/i.test(href)){el.setAttribute('href',href);el.setAttribute('rel','noreferrer noopener');}}
      if(visual){
        const classes=[...n.classList].filter(t=>visualClass.has(t));
        if(classes.length)el.className=classes.join(' ');
        if(n.getAttribute('aria-hidden')==='true')el.setAttribute('aria-hidden','true');
        if(tag==='details'&&(n.classList.contains('brief-more')||n.classList.contains('brief-terms')))el.setAttribute('open','');
        if(tag==='th'&&['row','col'].includes(n.getAttribute('scope')??''))el.setAttribute('scope',n.getAttribute('scope')!);
      }
      if(tag==='ol' && /^-?\d{1,9}$/.test(n.getAttribute('start')??''))el.setAttribute('start',n.getAttribute('start')!);
      parent.append(el);
    }
    for(const child of n.childNodes)append(child,el??parent);
  };
  if(!body.querySelector('h1')){const h=doc.createElement('h1');h.textContent=title;doc.body.append(h);}
  if(status){const note=doc.createElement('p');note.textContent=status;doc.body.append(note);}
  const target=visual?doc.createElement('main'):doc.body;
  if(visual){target.className='brief-document';doc.body.append(target);}
  for(const child of body.childNodes)append(child,target);
  return new Blob(['<!doctype html>\n',doc.documentElement.outerHTML],{type:'text/html;charset=utf-8'});
}
export function saveDocumentBlob(blob:Blob, filename:string) {
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=filename;document.body.append(link);link.click();link.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
