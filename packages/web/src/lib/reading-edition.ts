import { headingBranches, type HeadingBranch } from './document-outline';
import visualStyles from '../components/meetings/customer-plan.css?inline';

/** Downloads only the visible document, never app chrome, local paths, conversations or live embeds.
 * Copy semantic elements from our Markdown renderer, not arbitrary producer-supplied HTML. */
const allowed = new Set('h1 h2 h3 h4 h5 h6 p ul ol li blockquote table thead tbody tr th td strong b em del pre code hr br a'.split(' '));
const visualTags=new Set('div span small figure figcaption header section footer caption dl dt dd details summary'.split(' '));
// These classes belong to the renderer. Never copy producer-supplied style, SVG, data,
// event handlers or arbitrary accessibility attributes into a downloadable document.
const visualClass=new Set('brief-document brief-cover brief-kicker brief-kicker-rule brief-dot brief-deck brief-notices brief-open brief-more brief-limits brief-terms brief-section brief-heading brief-mark brief-mark-flow brief-mark-scope brief-mark-sample brief-mark-stage brief-mark-output brief-outputs brief-figure brief-flow brief-sequence brief-scenarios brief-number brief-scene-dot brief-table brief-topic brief-tag brief-planned brief-excluded brief-confirmed brief-pending brief-verify brief-note brief-examples brief-example brief-example-label brief-condition brief-stages brief-source brief-copy brief-chapter brief-facts brief-dependency brief-path brief-joins brief-work-table brief-task-id brief-owner brief-inputs brief-delivery brief-check brief-approaches brief-mobile-caption brief-context brief-decision-callout brief-business-list brief-range-table brief-stage-table brief-milestone-table brief-accept-table brief-package brief-task-card brief-acceptance brief-verification brief-issues-table brief-dag brief-dag-layers brief-dag-layer brief-dag-task brief-editorial brief-main-reading brief-decision-stack brief-decision-item brief-scope-grid brief-scope-title brief-scope-excluded brief-scope-list brief-milestone-list brief-milestone-number brief-milestone-ok brief-summary-table brief-detail brief-detail-body brief-reading-prose brief-full-map brief-examples-editorial brief-appendix brief-appendix-guide brief-project-chapter brief-project-group brief-project-module brief-module-heading brief-module-list brief-module-task-body brief-module-facts brief-module-sub brief-module-content brief-module-reference brief-requirement-heading brief-heading-number brief-user-modules brief-qa-modules brief-ops-modules brief-scenario-sections'.split(' '));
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
        if(tag==='details'&&(n.classList.contains('brief-more')||n.classList.contains('brief-terms')||n.classList.contains('brief-check')||(n.classList.contains('brief-detail')&&n.hasAttribute('open'))))el.setAttribute('open','');
        if(tag==='th'&&['row','col'].includes(n.getAttribute('scope')??''))el.setAttribute('scope',n.getAttribute('scope')!);
      }
      if(tag==='ol' && /^-?\d{1,9}$/.test(n.getAttribute('start')??''))el.setAttribute('start',n.getAttribute('start')!);
      parent.append(el);
    }
    for(const child of n.childNodes)append(child,el??parent);
  };
  if(!body.querySelector('h1')){const h=doc.createElement('h1');h.textContent=title;doc.body.append(h);}
  if(status&&!(visual&&status==='存在待决事项'&&body.querySelector('.brief-open'))){const note=doc.createElement('p');note.textContent=status;doc.body.append(note);}
  const target=visual?doc.createElement('main'):doc.body;
  if(visual){target.className='brief-document'+(body.classList.contains('brief-editorial')?' brief-editorial':'');doc.body.append(target);}
  for(const child of body.childNodes)append(child,target);
  if(visual){
    // Only connect anchors created here, never an id/href supplied in a model's prose.
    const headings=Array.from(target.querySelectorAll('h2,h3,h4,h5,h6')).filter(h=>!h.closest('.brief-copy'));
    headings.forEach((h,i)=>{const id='chapter-'+(i+1),summary=h.closest('summary'),details=summary?.parentElement;if(details?.localName==='details'&&details.classList.contains('brief-project-module')){const anchor=doc.createElement('span');anchor.id=id;anchor.className='brief-module-anchor';anchor.setAttribute('aria-hidden','true');anchor.textContent=h.textContent;summary!.after(anchor);}else h.id=id;});
    if(headings.length){
      const nav=doc.createElement('nav');nav.className='brief-offline-index';nav.setAttribute('aria-label','文档章节目录');
      const heading=doc.createElement('strong');heading.textContent='章节目录';nav.append(heading);
      function appendBranch(node:HeadingBranch,list:Element){
        const h=headings[node.index]!,li=doc.createElement('li'),a=doc.createElement('a');list.append(li);
        a.setAttribute('href','#chapter-'+(node.index+1));a.textContent=h.textContent;
        li.append(a);
        if(node.children.length){
          const details=doc.createElement('details'),summary=doc.createElement('summary'),ol=doc.createElement('ol');
          summary.textContent='展开小节（'+node.children.length+'）';details.append(summary,ol);li.append(details);
          node.children.forEach(child=>appendBranch(child,ol));
        }
      }
      const list=doc.createElement('ol');nav.append(list);headingBranches(headings.map(h=>Number(h.tagName[1]))).roots.forEach(n=>appendBranch(n,list));
      const cover=target.querySelector('.brief-cover');if(cover)cover.after(nav);else target.prepend(nav);
    }
  }
  return new Blob(['<!doctype html>\n',doc.documentElement.outerHTML],{type:'text/html;charset=utf-8'});
}
export function saveDocumentBlob(blob:Blob, filename:string) {
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=filename;document.body.append(link);link.click();link.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
