import { useLayoutEffect, useRef, useState } from 'react';
import { Download, ListTree } from 'lucide-react';
import { MarkdownText } from '../ui/MarkdownDocument';
import { Button, buttonStyles } from '../ui/Button';
import './plan-reader.css';

type Props = {text:string; download:string; stale?:boolean; unresolved:boolean; onDelivery:()=>void};
export function PlanReader({text,download,stale,unresolved,onDelivery}:Props) {
  const body = useRef<HTMLElement>(null);
  const toc = useRef<HTMLElement>(null);
  const [sections,setSections] = useState<HTMLElement[]>([]);
  const [active,setActive] = useState(0);
  const [source,setSource] = useState(false);
  useLayoutEffect(()=>{
    const el=body.current!;
    el.scrollTop=0;
    const headings=Array.from(el.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'));
    headings.forEach(h=>{h.tabIndex=-1;});
    setSections(headings);
    setActive(0);
    const sync=()=>{
      const top=el.getBoundingClientRect().top+35;
      let index=0;
      if(el.scrollTop>0 && el.scrollTop+el.clientHeight>=el.scrollHeight-2) index=Math.max(0,headings.length-1);
      else for(let i=0;i<headings.length;i++){
        if(headings[i]!.getBoundingClientRect().top>top) break;
        index=i;
      }
      setActive(index);
    };
    el.addEventListener('scroll',sync,{passive:true});
    const observer=new ResizeObserver(sync);
    observer.observe(el);
    return ()=>{el.removeEventListener('scroll',sync);observer.disconnect();};
  },[text,source]);
  useLayoutEffect(()=>{
    const nav=toc.current, link=nav?.querySelector<HTMLElement>('[aria-current]');
    if(!nav||!link)return;
    const offset=link.getBoundingClientRect().top-nav.getBoundingClientRect().top;
    if(offset<0||offset+link.offsetHeight>nav.clientHeight)nav.scrollTop+=offset-nav.clientHeight/2;
  },[active,sections]);
  return <section className="plan-reader" aria-label="项目计划书">
    <header>
      <strong className="mr-auto">项目计划书</strong>
      {stale&&<span className="text-warning">待更新</span>}
      {unresolved&&<span className="text-warning">存在待决事项</span>}
      <Button size="sm" variant="ghost" aria-pressed={source} onClick={()=>setSource(!source)}>{source?'阅读':'源文'}</Button>
      <a className={buttonStyles({size:'sm',variant:'ghost'})} href={download} download="solution.md"><Download className="size-4"/>下载</a>
      <Button size="sm" variant="secondary" onClick={onDelivery}>交付与运行</Button>
    </header>
    <div className="plan-layout">
      <article ref={body} tabIndex={0} aria-label="计划书正文">
        {source?<pre className="whitespace-pre-wrap">{text}</pre>:<MarkdownText text={text}/>}
      </article>
      {!source&&<aside><strong><ListTree size={16}/>目录</strong>
        <nav ref={toc} aria-label="计划书目录">
          {sections.map((h,i)=><button key={i} aria-current={active===i?'location':undefined}
            style={{paddingLeft:10+(Number(h.tagName[1])-1)*11}} onClick={event=>{
              const el=body.current!;
              el.scrollTop+=h.getBoundingClientRect().top-el.getBoundingClientRect().top-20;
              if(event.detail===0)h.focus({preventScroll:true});
            }}>{h.textContent}</button>)}
          {!sections.length&&<p>正文没有章节标题</p>}
        </nav>
      </aside>}
    </div>
  </section>;
}
