import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, CheckCheck, Columns2, Expand, Image as ImageIcon, MessageSquare, RotateCw, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '../ui/Button';
import type { DeliveryPin } from '../../lib/delivery-library';
import { fetchRunDetail } from '../../lib/api';
import type { ConversationEntry } from '../../types/workflow';
import './visual-review.css';

type Kind = 'capture'|'concept'|'demo'|'asset';
type Visual = {path:string;bytes:number;kind:Kind;blob:string};
type Gallery = { images:Visual[];excluded:number;graphVersion?:number;closed?:boolean;paused?:boolean };
const kinds: Record<Kind,string> = {capture:'运行截图 · 提交方标注',concept:'概念效果图',demo:'演示图',asset:'普通交付图片'};
const detail: Record<Kind,string> = {capture:'提交方标注为实机截图，未独立验证运行过程。',concept:'设计意图或生成的效果图，不是实机截图。',demo:'用于说明流程或场景，不能代替功能验收。',asset:'该图片随本版交付，未声明采集方式。'};
const valid=(item:Visual)=>typeof item?.path==='string' && Object.hasOwn(kinds,item.kind) && Number.isSafeInteger(item.bytes) && item.bytes>0 && item.bytes<=4194304 && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(item.blob);
const title=(path:string)=>path.split('/').pop()!.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ');
const href=(p:DeliveryPin,path?:string)=>{
  const params=new URLSearchParams({expectedRevision:p.revision,expectedCommit:p.commit});
  if(path!==undefined) params.set('path',path);
  return '/api/runs/'+encodeURIComponent(p.runId)+'/nodes/'+encodeURIComponent(p.nodeId)+'/visual-review'+(path===undefined?'':'/image')+'?'+params;
};
type Props={pin:DeliveryPin;messages:ConversationEntry[];closed:boolean;paused:boolean};
export function VisualReviewPanel({pin,messages,closed:runClosed,paused:runPaused}:Props) {
  const {runId,nodeId,commit,revision}=pin;
  const [gallery,setGallery]=useState<Gallery>(),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  const [chosen,setChosen]=useState(''),[checked,setChecked]=useState<string[]>([]),[open,setOpen]=useState<Visual[]>([]);
  const [usable,setUsable]=useState<string[]>([]),[broken,setBroken]=useState<string[]>([]);
  const [note,setNote]=useState(''),[sending,setSending]=useState(false),[reply,setReply]=useState(''),[sent,setSent]=useState('');
  const [page,setPage]=useState(0);
  const dialog=useRef<HTMLDialogElement>(null),busy=useRef(false);
  const mounted=useRef(false);
  const closed=gallery?.closed??runClosed,paused=gallery?.paused??runPaused;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    const scope={runId,nodeId,commit,revision};
    const ctrl=new AbortController(); setGallery(undefined);setError('');setBroken([]);setUsable([]);setPage(0);setChosen('');setChecked([]);setOpen([]);
    const signal=AbortSignal.any([ctrl.signal,AbortSignal.timeout(15000)]);
    fetch(href(scope),{cache:'no-store',signal})
      .then(async r=>{const body=await r.json();if(!r.ok)throw Error(body.message??'无法读取交付图片。');
        if(body.runId!==runId||body.nodeId!==nodeId||body.commit!==commit||body.revision!==revision||
          (body.graphVersion!==undefined&&(!Number.isSafeInteger(body.graphVersion)||body.graphVersion<1))||
          (body.closed!==undefined&&typeof body.closed!=='boolean')||(body.paused!==undefined&&typeof body.paused!=='boolean')||
          !Array.isArray(body.images)||body.images.length>512||!body.images.every(valid)) throw Error('版本或图片清单不一致。');
        let closed=body.closed,paused=body.paused;
        if(attempt>0&&(closed===undefined||paused===undefined)){
          const latest=await fetchRunDetail(runId,signal);
          const current=latest?.nodes.find(n=>n.id===nodeId);
          if(latest?.id!==runId||latest.recoveryIssue||!current||current.publishedCommit!==commit||current.delivery?.revision!==revision||
            (body.graphVersion!==undefined&&latest.graphVersion!==undefined&&body.graphVersion!==latest.graphVersion))
            throw Error('运行状态或交付版本已变化，请重新核对。');
          closed=latest.status==='completed';paused=latest.status==='paused';
        }
        if(!ctrl.signal.aborted)setGallery({images:body.images,excluded:body.excluded,graphVersion:body.graphVersion,closed,paused});})
      .catch(e=>{if(!ctrl.signal.aborted)setError(e?.name==='TimeoutError'?'读取超时，请重试。':e?.message??'图库不可用。');});
    return ()=>ctrl.abort();
  },[runId,nodeId,commit,revision,attempt,runClosed,runPaused]);
  useEffect(()=>{if(open.length && dialog.current && !dialog.current.open)dialog.current.showModal();},[open]);
  function toggle(path:string){setChecked(items=>items.includes(path)?items.filter(p=>p!==path):items.length<2?[...items,path]:items);}
  const historical=[...messages].reverse().find(m=>m.role==='user' && m.feedbackNodeId===nodeId && m.visualChoice?.commit===commit && m.visualChoice.revision===revision)?.visualChoice;
  const last=sent || historical?.path;
  async function send(){
    if(!chosen||busy.current||paused||!usable.includes(chosen)||broken.includes(chosen))return;
    busy.current=true;setSending(true);setReply('');
    try {
      const response=await fetch('/api/runs/'+encodeURIComponent(runId)+'/messages',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({nodeId,expectedGraphVersion:gallery?.graphVersion,text:note.trim()||'我选择这张图，作为下一步设计参考。',visualChoice:{expectedCommit:commit,expectedRevision:revision,path:chosen}})});
      const result=await response.json();
      if(!mounted.current)return;
      if(response.status===409){
        setChosen('');setChecked([]);setOpen([]);setAttempt(n=>n+1);
        throw Error((result.message??'交付或运行状态已变化。')+' 请重新核对版本并选择参考图。');
      }
      if(!response.ok || !result.ok)throw Error(result.message??result.reply??'反馈未确认，请核对编排器对话后重试。');
      setSent(chosen);setReply(closed?'新修订提议已记录；原版本保持不变。':'视觉偏好已交给编排器，不代表签收。');setNote('');
    } catch(e){if(mounted.current)setReply(e instanceof Error?e.message:'结果未确认，请核对编排器对话。');}
    finally{busy.current=false;if(mounted.current)setSending(false);}
  }
  const available=gallery?.images??[], viewed=available.slice(page*6,page*6+6);
  const collides=(path:string)=>available.some(image=>image.path!==path && title(image.path)===title(path));
  const name=(path:string)=>collides(path)?path:title(path);
  const ready=(path:string)=>usable.includes(path)&&!broken.includes(path);
  function markBroken(path:string){
    setBroken(list=>list.includes(path)?list:[...list,path]);setUsable(list=>list.filter(p=>p!==path));
    setChecked(list=>list.filter(p=>p!==path));setChosen(current=>current===path?'':current);
  }
  const close=()=>dialog.current?.close();
  return <section className="visual-review" aria-label="视觉交付评审" data-visual-review="">
    <header className="vr-head"><div className="vr-heading"><span className="vr-mark"><ImageIcon size={18}/></span>
      <div><h3>视觉交付</h3><p>看实际图片，再把偏好交给编排器。</p></div></div>
      {gallery&&<span className="vr-count">{available.length} 张图片</span>}</header>
    {!gallery && !error && <p className="vr-notice" role="status">正在核对当前交付版本…</p>}
    {error && <p className="vr-notice" role="status">{error} <button type="button" onClick={()=>setAttempt(n=>n+1)}><RotateCw size={13}/>重试</button></p>}
    {gallery && !available.length && <div className="vr-empty"><ImageIcon size={25}/><div><b>这一版没有可预览的图片</b><p>可查看文字和源码。视觉任务可随交付附上截图或效果图；这里不会用示例图补位。</p></div></div>}
    {gallery&&paused&&<p className="vr-notice" role="status">运行已暂停，暂不能提交意见。 <button type="button" onClick={()=>setAttempt(n=>n+1)}><RotateCw size={13}/>重新核对</button></p>}
    {Boolean(gallery?.excluded)&&<p className="vr-notice">另有 {gallery?.excluded} 项不支持预览。支持 PNG、JPEG 和 WebP，每张不超过 4 MiB。</p>}
    {!!available.length && <>
      <div className="vr-grid">{viewed.map(item=><article key={item.path} className="vr-card" data-chosen={chosen===item.path} data-visual-path={item.path}>
        <button type="button" className="vr-photo" onClick={()=>setOpen([item])} aria-label={'放大 '+name(item.path)} disabled={!ready(item.path)}>
          {broken.includes(item.path)?<span>图片未通过校验或解码失败</span>:<img alt={title(item.path)} loading="lazy" decoding="async" src={href(pin,item.path)}
          onLoad={()=>setUsable(list=>list.includes(item.path)?list:[...list,item.path])} onError={()=>markBroken(item.path)}/>}
          {!broken.includes(item.path)&&<span className="vr-enlarge"><Expand size={13}/></span>}
        </button>
        <div className="vr-caption"><small data-kind={item.kind} title={detail[item.kind]}>{kinds[item.kind]}</small><strong title={item.path}>{collides(item.path)?item.path.split('/').pop():title(item.path)}</strong>
          {collides(item.path)&&<code className="vr-origin" title={item.path}>{item.path.slice(0,item.path.lastIndexOf('/')+1)||'./'}</code>}
          <div className="vr-actions"><button type="button" aria-label={'选作参考：'+name(item.path)} aria-pressed={chosen===item.path} disabled={!usable.includes(item.path)||broken.includes(item.path)||sending}
            onClick={()=>{setChosen(current=>current===item.path?'':item.path);setReply('');}}>{chosen===item.path?<Check size={13}/>:<span className="vr-radio"/>}{chosen===item.path?'已选作参考':'选作参考'}</button>
          <button type="button" aria-label={'加入对照：'+name(item.path)} aria-pressed={checked.includes(item.path)} disabled={!ready(item.path)||(!checked.includes(item.path)&&checked.length>=2)}
            onClick={()=>toggle(item.path)}><Columns2 size={13}/>{checked.includes(item.path)?'已对照':'加入对照'}</button></div>
        </div></article>)}</div>
      <div className="vr-compare"><small role="status">{checked.length?('已加入对照 '+checked.length+'/2'):'可选择两张图对照'}</small>
        {available.length>6 && <span className="vr-pager"><button type="button" disabled={!page} onClick={()=>setPage(n=>n-1)}>上一页</button> {page+1}/{Math.ceil(available.length/6)} <button type="button" disabled={(page+1)*6>=available.length} onClick={()=>setPage(n=>n+1)}>下一页</button></span>}
        <button type="button" disabled={checked.length!==2} onClick={()=>setOpen(checked.flatMap(p=>available.filter(i=>i.path===p)))}><Columns2 size={14}/>查看对照</button></div>
      <div className="vr-response"><label><span><MessageSquare size={14}/>{closed?'向编排器提议新修订':'给编排器的意见'}</span>
        <textarea rows={2} value={note} disabled={sending||paused} maxLength={2000} onChange={e=>setNote(e.target.value)} placeholder="例如：保留这版的信息布局，把筛选移到右侧。"/></label>
        <div><small>{paused?'当前运行已暂停。':chosen?'参考：'+name(chosen):'请先选择一张参考图。'} {closed?'不会更改已签收版本。':'选图不是正式签收。'}</small>
        <Button variant="primary" size="sm" disabled={!chosen||!usable.includes(chosen)||broken.includes(chosen)||sending||paused} onClick={()=>void send()}>{sending?'发送中…':'发给编排器'}<ArrowUpRight size={14}/></Button></div>
      </div></>}
    {reply&&<p className="vr-feedback" role="status">{reply}</p>}
    {last&&<p className="vr-history"><CheckCheck size={14}/>上次反馈：{name(last)} <Link to={'/runs/'+encodeURIComponent(runId)+'?pm=1'}>编排器对话</Link></p>}
    {open.length>0&&<dialog ref={dialog} className="vr-dialog" aria-label={open.length===2?'候选图片对照':'交付图大图'} onClose={()=>setOpen([])}>
      <div className="vr-dialog-head"><strong>{open.length===2?'候选方案对照':'交付图片'}</strong><button type="button" autoFocus onClick={close} aria-label="关闭大图"><X size={17}/></button></div>
      <div className="vr-lightbox" data-count={open.length}>{open.map(item=><figure key={item.path}>{broken.includes(item.path)?<p className="vr-notice" role="status">无法重新读取这张图；请返回图库核对版本。</p>:<img src={href(pin,item.path)} alt={name(item.path)} onError={()=>markBroken(item.path)}/> }
        <figcaption><b>{title(item.path)}</b><span>{kinds[item.kind]}</span><p>{detail[item.kind]}</p><code>{item.path}</code></figcaption></figure>)}</div>
    </dialog>}
  </section>;
}
