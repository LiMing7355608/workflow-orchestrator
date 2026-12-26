import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BookOpenText, ChevronRight, Download, ListTree } from 'lucide-react';
import { Link } from 'react-router-dom';
import { MarkdownText } from '../ui/MarkdownDocument';
import { Button, buttonStyles } from '../ui/Button';
import { readableWorkDocument } from '../../lib/readable-work-document';
import { readingEdition, saveDocumentBlob } from '../../lib/reading-edition';
import './plan-reader.css';

type Props = {text:string; download?:string; title?:string; filename?:string; stale?:boolean;
  unresolved?:boolean; onDelivery?:()=>void; focusLink?:string; plain?:boolean; backLink?:{to:string;label:string}; relatedLink?:{to:string;label:string}};
export function PlanReader({text,download,title='项目计划书',filename='solution.md',stale,unresolved,onDelivery,focusLink,plain,backLink,relatedLink}:Props) {
  const body=useRef<HTMLElement>(null), toc=useRef<HTMLElement>(null), frame=useRef<HTMLElement>(null);
  const [sections,setSections]=useState<HTMLElement[]>([]),[active,setActive]=useState(0);
  const [source,setSource]=useState(false),[narrow,setNarrow]=useState(false);
  const [showToc,setShowToc]=useState<boolean|null>(null);
  const showOutline=showToc??!narrow, formatted=useMemo(()=>plain?text:readableWorkDocument(text),[text,plain]);
  const status=[stale?'计划待更新':'',unresolved?'存在待决事项':''].filter(Boolean).join(' · ');
  useLayoutEffect(()=>{
    const el=frame.current!;const update=()=>setNarrow(el.clientWidth<=720);update();
    const ro=new ResizeObserver(update);ro.observe(el);return()=>ro.disconnect();
  },[]);
  useLayoutEffect(()=>{
    const el=body.current!;el.scrollTop=0;
    const headings=Array.from(el.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'));
    headings.forEach(h=>{h.tabIndex=-1});
    setSections(headings);setActive(0);
    let raf=0;let offsets:number[]=[];
    const cache=()=>{const start=el.getBoundingClientRect().top-el.scrollTop;offsets=headings.map(h=>h.getBoundingClientRect().top-start);};
    const sync=()=>{raf=0;let i=0,lo=0,hi=offsets.length;
      if(el.scrollTop>0&&el.scrollTop+el.clientHeight>=el.scrollHeight-2)i=Math.max(0,hi-1);
      else {while(lo<hi){const mid=(lo+hi)>>>1;if(offsets[mid]!<=el.scrollTop+35)lo=mid+1;else hi=mid;}i=Math.max(0,lo-1);}
      setActive(i);};
    const scroll=()=>{if(!raf)raf=requestAnimationFrame(sync);};
    const resize=()=>{cache();sync();};resize();
    el.addEventListener('scroll',scroll,{passive:true});
    const ro=new ResizeObserver(resize);ro.observe(el);if(el.firstElementChild)ro.observe(el.firstElementChild);
    return()=>{el.removeEventListener('scroll',scroll);ro.disconnect();cancelAnimationFrame(raf);};
  },[text,source,plain]);
  useLayoutEffect(()=>{
    const nav=toc.current,link=nav?.querySelector<HTMLElement>('[aria-current]');
    if(!nav||!link)return;
    const delta=link.getBoundingClientRect().top-nav.getBoundingClientRect().top;
    if(delta<0||delta+link.offsetHeight>nav.clientHeight)nav.scrollTop+=delta-nav.clientHeight/2;
  },[active,sections,showOutline]);
  const goToSection=(heading:HTMLElement,focus:boolean)=>{
    const el=body.current;if(!el)return;
    el.scrollTop+=heading.getBoundingClientRect().top-el.getBoundingClientRect().top-15;
    if(narrow)setShowToc(false);
    if(focus)requestAnimationFrame(()=>{if(heading.isConnected)heading.focus({preventScroll:true});});
  };
  const fileBase=filename.replace(/\.(md|markdown|txt)$/i,'').replace(/[^a-zA-Z0-9_.-]+/g,'-').replace(/^-+|-+$/g,'')||'project-document';
  return <section ref={frame} className="plan-reader" aria-label={title}>
    <header>
      {backLink&&<Link to={backLink.to} className={buttonStyles({size:'sm',variant:'ghost'})} aria-label={backLink.label}><ArrowLeft size={14} aria-hidden="true"/>列表</Link>}
      <strong className="mr-auto">{title}</strong>
      {status&&<span className="text-warning" role="status">{status}</span>}
      {!source&&sections.length>0&&<Button size="sm" variant="ghost" aria-expanded={showOutline} onClick={()=>setShowToc(!showOutline)}><ListTree size={15} aria-hidden="true"/>目录</Button>}
      <Button size="sm" variant="ghost" aria-pressed={source} onClick={()=>setSource(!source)}>{source?'返回阅读':'源文'}</Button>
      {download?<a className={buttonStyles({size:'sm',variant:'ghost'})} href={download} download={filename}><Download className="size-4" aria-hidden="true"/>原文件</a>
        :<Button size="sm" variant="ghost" onClick={()=>saveDocumentBlob(new Blob([text],{type:'text/plain;charset=utf-8'}),filename)}><Download size={15} aria-hidden="true"/>原文件</Button>}
      {!source&&<Button size="sm" variant="secondary" onClick={()=>{const page=body.current?.firstElementChild;if(page)saveDocumentBlob(readingEdition(page,title,status),fileBase+'-reader.html');}}><BookOpenText size={15} aria-hidden="true"/>下载阅读版</Button>}
      {focusLink&&<Link className={buttonStyles({size:'sm',variant:'ghost'})} to={focusLink}>专注阅读<ChevronRight size={14} aria-hidden="true"/></Link>}
      {relatedLink&&<Link to={relatedLink.to} className={buttonStyles({size:'sm',variant:'ghost'})}>{relatedLink.label}<ChevronRight size={14} aria-hidden="true"/></Link>}
      {onDelivery&&<Button size="sm" variant="ghost" onClick={onDelivery}>交付与运行</Button>}
    </header>
    <div className="plan-layout">
      <article ref={body} tabIndex={0} aria-label="文档正文">
        {source||plain?<div className="plan-plain"><pre>{text}</pre></div>:<MarkdownText text={formatted}/>}
      </article>
      {!source&&showOutline&&sections.length>0&&<aside><strong><ListTree size={16} aria-hidden="true"/>章节目录</strong>
        <nav ref={toc} aria-label="文档章节目录">
          {sections.map((h,i)=><button type="button" key={i} aria-current={active===i?'location':undefined}
            style={{paddingInlineStart:8+Math.min(3,Math.max(0,Number(h.tagName[1])-2))*11}} onClick={event=>goToSection(h,event.detail===0)}
            onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();goToSection(h,true);}}}>{h.textContent}</button>)}
        </nav>
      </aside>}
    </div>
  </section>;
}
