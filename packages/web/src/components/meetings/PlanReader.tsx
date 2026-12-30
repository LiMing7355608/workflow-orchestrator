import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowLeft, BookOpenText, ChevronDown, ChevronRight, Code2, Download, ListTree, Play } from 'lucide-react';
import { Link } from 'react-router-dom';
import { MarkdownText } from '../ui/MarkdownDocument';
import { Button, buttonStyles } from '../ui/Button';
import { readableWorkDocument } from '../../lib/readable-work-document';
import { readingEdition, saveDocumentBlob } from '../../lib/reading-edition';
import { rememberReaderPosition, takeReaderPosition } from '../../lib/document-return';
import { headingBranches, branchPath, type HeadingBranch } from '../../lib/document-outline';
import type { MeetingReadingVisual } from '../../../../core/src/meeting-reading-visual';
import { CustomerPlan } from './CustomerPlan';
import './plan-reader.css';

const hiddenByDetails=(heading:HTMLElement)=>{let ancestor=heading.parentElement;while(ancestor){if(ancestor instanceof HTMLDetailsElement&&!ancestor.open&&!(ancestor.querySelector(':scope > summary')?.contains(heading)))return true;ancestor=ancestor.parentElement;}return false;};
function revealHeading(heading:HTMLElement){let ancestor=heading.parentElement;while(ancestor){if(ancestor instanceof HTMLDetailsElement)ancestor.open=true;ancestor=ancestor.parentElement;}}
const tocPreference='project-docs:outline-width';
const readTocWidth=()=>{try{const value=Number(localStorage.getItem(tocPreference));return Number.isFinite(value)&&value>=170&&value<=520?value:260;}catch{return 260;}};
type NavLink = { to:string; label:string; prominent?:boolean };
type Props = {text:string;original?:string; tasks?:import('../../types/operations').MeetingTask[]; download?:string; title?:string; filename?:string; stale?:boolean; unresolved?:boolean;
  onDelivery?:()=>void; focusLink?:string; plain?:boolean; backLink?:NavLink; relatedLink?:NavLink;
  editionBar?:ReactNode; description?:string; customerView?:{visual:MeetingReadingVisual;round:number};readingKey?:string; positionKey?:string; runAction?:{to?:string;label:string;hint:string}};
export function PlanReader({text,original,tasks,download,title='项目计划书',filename='solution.md',stale,unresolved,onDelivery,focusLink,plain,backLink,relatedLink,editionBar,description,customerView,readingKey,positionKey,runAction}:Props) {
  const body=useRef<HTMLElement>(null), toc=useRef<HTMLElement>(null), frame=useRef<HTMLElement>(null),tocToggle=useRef<HTMLButtonElement>(null);
  const drag=useRef<{pointer:number;x:number;width:number;latest:number}|null>(null);
  const [frameWidth,setFrameWidth]=useState(0),[preferredWidth,setPreferredWidth]=useState(readTocWidth),[resizing,setResizing]=useState(false);
  const maxToc=Math.max(170,Math.min(520,frameWidth<=720?Math.floor(frameWidth*.88):Math.floor(Math.min(frameWidth*.47,frameWidth-420))));
  const tocWidth=Math.min(maxToc,Math.max(170,preferredWidth));
  function sizeTo(width:number,save=true){const w=Math.max(170,Math.min(maxToc,Math.round(width)));setPreferredWidth(w);if(save){try{localStorage.setItem(tocPreference,String(w));}catch{}}}
  function resizeStart(event:ReactPointerEvent<HTMLDivElement>){if(event.button!==0)return;event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);drag.current={pointer:event.pointerId,x:event.clientX,width:tocWidth,latest:tocWidth};setResizing(true);}
  function resizeMove(event:ReactPointerEvent<HTMLDivElement>){const d=drag.current;if(d?.pointer===event.pointerId){d.latest=d.width+d.x-event.clientX;sizeTo(d.latest,false);}}
  function resizeEnd(event:ReactPointerEvent<HTMLDivElement>){if(drag.current?.pointer!==event.pointerId)return;sizeTo(drag.current.latest);drag.current=null;setResizing(false);}
  function resizeKey(event:ReactKeyboardEvent<HTMLDivElement>){if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();sizeTo(event.key==='Home'?170:event.key==='End'?maxToc:tocWidth+(event.key==='ArrowLeft'?16:-16));}
  const restoring=useRef<ReturnType<typeof takeReaderPosition>>(undefined);
  const [sections,setSections]=useState<HTMLElement[]>([]),[active,setActive]=useState(0);
  const [source,setSource]=useState(false),[narrow,setNarrow]=useState(false);
  const [showToc,setShowToc]=useState<boolean|null>(null),[open,setOpen]=useState<Set<number>>(new Set());
  const tocId=useId(),runHintId=useId(),showOutline=showToc??!narrow;
  const formatted=useMemo(()=>{
    if(plain)return text;
    // Older generated reading copies included raw dispute rows. Preserve the
    // signed source, downloads and execution spec; only compact the reading view.
    const content=filename==='project-plan.md' && text.includes('| 事项 | 内容 | 当前说法 |')
      ? text.replace(/^\|[^\n]+\| (?:还要核实|等你决定) \|[ \t]*\r?\n/gmu,'')
      : text;
    return readableWorkDocument(content);
  },[text,plain,filename]);
  const tree=useMemo(()=>headingBranches(sections.map(h=>Number(h.tagName[1]))),[sections]);
  const trail=useMemo(()=>branchPath(tree.flat,active),[tree,active]);
  const status=[stale?'计划待更新':'',unresolved?'存在待决事项':''].filter(Boolean).join(' · ');
  useLayoutEffect(()=>{setSource(false);},[text]);
  useLayoutEffect(()=>{
    const el=frame.current!;const update=()=>{setFrameWidth(el.clientWidth);setNarrow(el.clientWidth<=720);};update();
    const ro=new ResizeObserver(update);ro.observe(el);return()=>ro.disconnect();
  },[]);
  useLayoutEffect(()=>{
    const el=body.current!;el.scrollTop=0;
    const headings=Array.from(el.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')).filter(h=>!h.closest('.brief-copy'));
    headings.forEach(h=>{h.tabIndex=-1;});
    setSections(headings);setActive(0);
    setOpen(new Set(customerView?.visual.enterprise?headings.flatMap((h,i)=>h.tagName==='H1'||h.tagName==='H2'?[i]:[]):headings[0]?.tagName==='H1' ? customerView&&headings[1]?.tagName==='H2'?[0,1]:[0]:[]));
    let raf=0;let offsets:{index:number;top:number}[]=[];
    const cache=()=>{const start=el.getBoundingClientRect().top-el.scrollTop;offsets=headings.flatMap((h,index)=>hiddenByDetails(h)?[]:[{index,top:h.getBoundingClientRect().top-start}]);};
    const sync=()=>{raf=0;let i=0,lo=0,hi=offsets.length;
      if(el.scrollTop>0&&el.scrollTop+el.clientHeight>=el.scrollHeight-2)i=Math.max(0,hi-1);
      else {while(lo<hi){const mid=(lo+hi)>>>1;if(offsets[mid]!.top<=el.scrollTop+35)lo=mid+1;else hi=mid;}i=Math.max(0,lo-1);}
      setActive(offsets[i]?.index??0);};
    const scroll=()=>{
      if(positionKey&&!source){try{sessionStorage.setItem('plan-reader-position:'+positionKey,String(el.scrollTop));}catch{/* optional tab storage */}}
      if(!raf)raf=requestAnimationFrame(sync);
    };
    const resize=()=>{cache();sync();};
    const saved=takeReaderPosition(source?undefined:readingKey);
    if(saved){ // Restoring disclosure state keeps the chosen paragraph stationary after returning from the meeting.
      const wasOpen=new Set(saved.expanded);el.querySelectorAll('details').forEach((d,i)=>{d.open=wasOpen.has(i);});restoring.current=saved;
    }
    if(!saved&&positionKey&&!source){
      try{const previous=Number(sessionStorage.getItem('plan-reader-position:'+positionKey));if(Number.isFinite(previous)&&previous>0)el.scrollTop=previous;}catch{/* optional */}
    }
    resize();
    el.addEventListener('scroll',scroll,{passive:true});el.addEventListener('toggle',resize,true);
    const ro=new ResizeObserver(resize);ro.observe(el);if(el.firstElementChild)ro.observe(el.firstElementChild);
    return()=>{el.removeEventListener('scroll',scroll);el.removeEventListener('toggle',resize,true);ro.disconnect();cancelAnimationFrame(raf);};
  },[text,source,plain,customerView?.visual,readingKey,positionKey]);
  useLayoutEffect(()=>{
    // Wait for the outline column (which changes wrapping and available scroll range)
    // to be committed before restoring the saved section on the visible page.
    const pos=restoring.current,el=body.current,h=pos&&sections[pos.section];
    if(source||!readingKey||pos?.key!==readingKey||!el||!h||!h.isConnected)return;
    const restore=()=>{el.scrollTop+=h.getBoundingClientRect().top-el.getBoundingClientRect().top+pos.offset;};
    restore();const raf=requestAnimationFrame(()=>{restore();restoring.current=undefined;});
    return ()=>cancelAnimationFrame(raf);
  },[sections,readingKey,source]);
  useLayoutEffect(()=>{
    const ancestors=trail.slice(0,-1);
    if(ancestors.length)setOpen(prev=>ancestors.every(n=>prev.has(n))?prev:new Set([...prev,...ancestors]));
  },[trail]);
  useLayoutEffect(()=>{
    const nav=toc.current,link=nav?.querySelector<HTMLElement>('[aria-current]');
    if(!nav||!link||link.closest('[hidden]'))return;
    const delta=link.getBoundingClientRect().top-nav.getBoundingClientRect().top;
    if(delta<0||delta+link.offsetHeight>nav.clientHeight)nav.scrollTop+=delta-nav.clientHeight/2;
  },[active,sections,showOutline,open]);
  const goToSection=(index:number,focus:boolean)=>{
    const el=body.current,heading=sections[index];if(!el||!heading)return;
    revealHeading(heading);if(narrow)setShowToc(false);
    requestAnimationFrame(()=>{if(!heading.isConnected)return;el.scrollTop+=heading.getBoundingClientRect().top-el.getBoundingClientRect().top-15;if(focus)heading.focus({preventScroll:true});});
  };
  const toggle=(index:number)=>setOpen(previous=>{const next=new Set(previous);if(next.has(index))next.delete(index);else next.add(index);return next;});
  function row(node:HeadingBranch):ReactNode {
    const {index,children}=node,expanded=open.has(index),label=sections[index]?.textContent||'无标题章节',group=tocId+'-group-'+index;
    return <li key={index}><div className="outline-row" data-branch-active={trail.includes(index)||undefined}>
      {children.length>0?<button type="button" className="outline-toggle" aria-controls={group} aria-label={(expanded?'收起':'展开')+'：'+label}
        aria-expanded={expanded} onClick={()=>toggle(index)}>{expanded?<ChevronDown size={14}/>:<ChevronRight size={14}/>}</button>:<span className="outline-spacer"/>}
      <button type="button" className="outline-link" aria-current={active===index?'location':undefined} onClick={e=>goToSection(index,e.detail===0)}>{label}</button>
    </div>{children.length>0&&<ol id={group} hidden={!expanded}>{expanded&&children.map(row)}</ol>}</li>;
  }
  const fileBase=filename.replace(/\.(md|markdown|txt)$/i,'').replace(/[^a-zA-Z0-9_.-]+/g,'-').replace(/^-+|-+$/g,'')||'project-document';
  return <section ref={frame} className="plan-reader" aria-label={title}>
    <header className="reader-heading">
      <div className="reader-heading-line">{backLink&&<Link to={backLink.to} className={buttonStyles({size:'sm',variant:'ghost'})} aria-label={backLink.label}><ArrowLeft size={14} aria-hidden="true"/>列表</Link>}
        <strong>{title}</strong>{status&&<span className="reader-caution" role="status">{status}</span>}
      </div>
      <div className="reader-tools">
        {!source&&sections.length>0&&<Button ref={tocToggle} size="sm" variant="ghost" aria-expanded={showOutline} aria-controls={tocId}
          onClick={()=>{setShowToc(!showOutline);if(!showOutline&&narrow)requestAnimationFrame(()=>toc.current?.querySelector<HTMLButtonElement>('.outline-link[aria-current],.outline-link')?.focus());}}><ListTree size={15} aria-hidden="true"/>目录</Button>}
        {!source&&customerView?.visual.enterprise&&<Button size="sm" variant="ghost" onClick={()=>{const groups=Array.from(body.current?.querySelectorAll<HTMLDetailsElement>('.brief-detail')??[]);const expand=groups.some(d=>!d.open);groups.forEach(d=>{d.open=expand;});}}>展开/收起明细</Button>}
        <Button size="sm" variant="ghost" aria-pressed={source} onClick={()=>setSource(!source)}><Code2 size={14} aria-hidden="true"/>{source?'返回阅读':'源文'}</Button>
        {download?<a className={buttonStyles({size:'sm',variant:'ghost'})} href={download} download={filename}><Download size={14} aria-hidden="true"/>原文件</a>
          :<Button size="sm" variant="ghost" onClick={()=>saveDocumentBlob(new Blob([original??text],{type:'text/markdown;charset=utf-8'}),original?'execution-spec.md':filename)}><Download size={14} aria-hidden="true"/>原文件</Button>}
        {!source&&<Button size="sm" variant="ghost" onClick={()=>{const page=body.current?.querySelector('.brief-document[data-customer-plan]')??body.current?.firstElementChild;if(page)saveDocumentBlob(readingEdition(page,title,[description,status].filter(Boolean).join(' · ')),fileBase+'-reader.html');}}><BookOpenText size={14} aria-hidden="true"/>下载阅读版</Button>}
        {focusLink&&<Link className={buttonStyles({size:'sm',variant:'ghost'})} to={focusLink}>专注阅读<ChevronRight size={14}/></Link>}
        {relatedLink&&<Link to={relatedLink.to} className={buttonStyles({size:'sm',variant:relatedLink.prominent?'secondary':'ghost'})} data-related-meeting={relatedLink.prominent||undefined} onClick={e=>{
          if(relatedLink.prominent&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey&&!source&&body.current&&sections[active])
            rememberReaderPosition(readingKey,active,body.current.getBoundingClientRect().top-sections[active]!.getBoundingClientRect().top,
              Array.from(body.current.querySelectorAll('details')).flatMap((d,i)=>d.open?[i]:[]));
        }}>{relatedLink.label}<ChevronRight size={14} aria-hidden="true"/></Link>}
        {onDelivery&&<Button size="sm" variant="ghost" onClick={onDelivery}>交付与运行</Button>}
        {runAction&&(runAction.to?<Link className={buttonStyles({size:'sm',variant:'primary'})} to={runAction.to} title={runAction.hint} aria-describedby={runHintId}><Play size={13} aria-hidden="true"/>{runAction.label}</Link>:
          <Button size="sm" variant="secondary" disabled aria-describedby={runHintId}>{runAction.label}</Button>)}
      </div>
    </header>
    {(editionBar||description||runAction)&&<div className="reader-editions">{editionBar}<span>{description}</span>
      {runAction&&<span id={runHintId} className={runAction.to?'sr-only':'reader-hint'}>{runAction.hint}</span>}</div>}
    <div className="plan-layout" data-resizing={resizing||undefined} style={{'--outline-width':tocWidth+'px'} as React.CSSProperties}>
      <article ref={body} tabIndex={0} aria-label="文档正文">{source||plain?<div className="plan-plain"><pre>{original??text}</pre></div>:<div>{customerView?<CustomerPlan visual={customerView.visual} round={customerView.round} markdown={text} title={title} unresolved={unresolved}/>:<MarkdownText text={formatted}/>}
        {tasks?.length && !customerView?.visual.work ? <section className="plan-roadmap"><h2>执行路径与验收</h2>
          <ol>{tasks.map(t=><li key={t.id}><details>
            <summary><strong>{t.id} · {t.title}</strong> · {t.owner} · {t.state==='conditional'?'有前置条件':'可安排'}
              <small>{t.stage} · {t.dependsOn.length?'依赖 '+t.dependsOn.join('、'):'无前置任务'}</small>
            </summary>
            <p>{t.objective}</p>
            <ol>{t.steps.map((step,i)=><li key={i}>{step}</li>)}</ol>
            <p>交付物 · {t.artifacts.join('、')}</p>
            {t.acceptance.map((a,i)=><p key={i}>验收 · {a.procedure} → {a.expected}</p>)}
          </details></li>)}</ol>
        </section>:null}</div>}</article>
      {!source&&showOutline&&sections.length>0&&<aside id={tocId} aria-label="目录栏" onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();setShowToc(false);tocToggle.current?.focus();}}}>
        <div className="outline-resize" role="separator" tabIndex={0} aria-label="调整目录宽度" aria-orientation="vertical" aria-valuemin={170} aria-valuemax={maxToc} aria-valuenow={tocWidth} aria-valuetext={tocWidth+' 像素'} title="拖动调整目录宽度；键盘使用左右方向键" onPointerDown={resizeStart} onPointerMove={resizeMove} onPointerUp={resizeEnd} onPointerCancel={resizeEnd} onLostPointerCapture={resizeEnd} onKeyDown={resizeKey}><span/></div>
        <div className="outline-heading"><ListTree size={15} aria-hidden="true"/>章节目录{customerView&&<small>{sections.filter(h=>h.tagName==='H2').length} 章</small>}</div>
        <nav ref={toc} aria-label="文档章节目录"><ol>{tree.roots.map(row)}</ol></nav>
      </aside>}
    </div>
  </section>;
}
