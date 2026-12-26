import { ArrowLeft, ArrowRight, BookOpenText, FileText, Files, Image, List } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PlanSupportingRecords } from '../components/meetings/PlanSupportingRecords';
import { PlanReader } from '../components/meetings/PlanReader';
import { Button, buttonStyles } from '../components/ui/Button';
import { Notice, SearchControl } from '../components/ui/Workspace';
import { fetchDeliveryIndex, fetchMeeting, fetchMeetings } from '../lib/api';
import { readArtifact, readArtifactPin, readManifest, type ArtifactFile } from '../lib/artifact-workbench';
import { deliveryLink, type DeliveryPin } from '../lib/delivery-library';
import { useLiveSnapshot } from '../lib/use-live-snapshot';
import { useRunListSource } from '../lib/run-list-source';
import { usePageTitle } from '../lib/use-page-title';
import { publishedMeetingReport } from '../../../core/src/meeting-report-bytes';
import { reportLink } from '../lib/meeting-document';
import { matchingHumanBrief, meetingRunPin, documentRunLink, documentReportHash } from '../lib/document-handoff';
import { checkedReadingVisual } from '../lib/visual-reading';
import './project-documents.css';

const filesHome='/documents?tab=files';
const date=(s:string)=>Number.isFinite(Date.parse(s))?new Date(s).toLocaleDateString('zh-CN'):'';
const versionKey=(pin:DeliveryPin)=>JSON.stringify([pin.runId,pin.nodeId,pin.commit,pin.revision]);
export { reportLink };
export function documentFilesLink(item:DeliveryPin, file?:string) {
  const p=new URLSearchParams({tab:'files',runId:item.runId,nodeId:item.nodeId,expectedCommit:item.commit,expectedRevision:item.revision});
  if(file)p.set('file',file);return '/documents?'+p;
}
export function readableFile(f:ArtifactFile) {
  return f.kind==='image'||(f.kind==='text' && /\.(md|markdown|txt)$/i.test(f.path));
}
const baseName=(path:string)=>path.split('/').at(-1)||path;
const originalLink=buttonStyles({size:'sm',variant:'ghost'});
function Retry({onClick}: {onClick:()=>void}) {return <Button size="sm" variant="ghost" onClick={onClick}>重试</Button>;}
function Back({to,children}:{to:string;children:React.ReactNode}){return <Link to={to} className={originalLink}><ArrowLeft size={14} aria-hidden="true"/>{children}</Link>;}
function More({total,limit,more}:{total:number;limit:number;more:()=>void}){return total>limit?<Button variant="ghost" size="sm" onClick={more}>再看 {Math.min(40,total-limit)} 项</Button>:null;}
function Empty({title,detail}: {title:string;detail:string}) {return <section className="docs-empty" role="status"><BookOpenText size={22} aria-hidden="true"/><div><strong>{title}</strong><p>{detail}</p></div></section>;}
function RunSpec({id,title}:{id:string;title:string}) {
  const {data,loading,reload}=useLiveSnapshot(async()=>{
    const url='/api/runs/'+encodeURIComponent(id)+'/plan-files/spec.md';
    const r=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!r.ok||!/^text\/markdown(?:[;\s]|$)/i.test(r.headers.get('content-type')??''))return null;
    const body=await r.text();return body.trim().length?body:null;
  });
  const backLink={to:'/documents?tab=specs',label:'返回运行规格列表'};
  if(loading)return <Notice tone="loading">正在读取文档…</Notice>;
  if(data===null)return <Notice tone="warning">这条运行的规格文件尚未写入或暂不可读。<Retry onClick={reload}/><Back to={backLink.to}>{backLink.label}</Back></Notice>;
  return <div className="docs-focused-report"><PlanReader text={data} filename="spec.md" title={title} backLink={backLink} relatedLink={{to:'/runs/'+encodeURIComponent(id)+'?view=plan',label:'任务拆解'}}/></div>;
}
function MeetingDocument({id,fromReview}:{id:string;fromReview:boolean}){
  const {data,loading,reload}=useLiveSnapshot(async()=>{
    const room=await fetchMeeting(id,AbortSignal.timeout(8000));
    return room?.id===id ? {room,hash:await documentReportHash(room.report)} : null;
  });
  const room=data?.room;
  const [technical,setTechnical]=useState(false);
  if(loading)return <Notice tone="loading">正在读取计划书…</Notice>;
  if(!room||room.id!==id||!room.reportOutcome||!room.report?.trim())return <Notice tone="warning">没有找到这份已交付的计划书。<Retry onClick={reload}/><Back to="/documents">返回列表</Back></Notice>;
  const brief=matchingHumanBrief(room,data?.hash),pin=meetingRunPin(room,data?.hash),reading=Boolean(brief&&!technical);
  const link='/meetings/'+encodeURIComponent(room.id)+(fromReview?'?tab=review':'?tab=discussion');
  const visual=reading && !(brief?.mode==='derived'&&brief.visual?.origin==='chair') ? checkedReadingVisual(brief?.visual) : undefined;
  const action=pin?{to:documentRunLink(pin),label:pin.mode==='confirmed'?'用此规格运行':'用此规格试运行',
    hint:pin.mode==='confirmed'?'打开新建运行，核对规格、目录和授权后再确认。':'仍有待确认条件。只打开试运行配置，不派发任务。'}:
    {label:'用此规格运行',hint:room.reportStale?'规格已变更，请回会议重新交付。':room.needsAdjudication?'待裁决，请先回会议确认。':'尚未开放运行，请先核对会议交付。'};
  const description=reading?(brief!.mode==='chair'?'主持人根据本轮会议回执整理':'根据已交付的会议规格整理，不是新的主持人发言')+(brief!.fileState==='embedded'?' · 单独文件未写入，可下载当前版本':''):
    brief?'原始执行规格，用于任务拆解与验收。':room.focused?.phase==='delivered'&&!room.focused.plan?'本轮未形成有效计划；以下是评审记录，不能用于正式运行。':'历史交付原文，未附单独的主持人阅读版。';
  return <div className="docs-focused-report"><PlanReader text={reading?brief!.markdown:publishedMeetingReport(room.report)} filename={reading?'project-plan.md':'execution-spec.md'}
    title={room.title} stale={room.reportStale} unresolved={room.reportOutcome==='unresolved'} description={description} backLink={{to:'/documents',label:'返回计划书列表'}}
    runAction={action} readingKey={data?.hash&&!room.reportStale?JSON.stringify([room.id,room.revision,room.focused?.number,data.hash,reading?'reader':'spec']):undefined} customerView={visual&&brief?{visual,round:brief.round}:undefined} relatedLink={{to:link,label:fromReview?'返回复核与裁决':'返回会议协作',prominent:true}}
    editionBar={<>{brief&&<div role="group" aria-label="计划书版本"><button type="button" aria-pressed={reading} onClick={()=>setTechnical(false)}>用户计划书</button>
      <button type="button" aria-pressed={!reading} onClick={()=>setTechnical(true)}>执行规格</button></div>}<PlanSupportingRecords room={room}/></>}/></div>;
}
function Plans() {
  const {data,loading,reload}=useLiveSnapshot(()=>fetchMeetings(AbortSignal.timeout(8000)));
  const [query,setQuery]=useState(''),[limit,setLimit]=useState(40);
  if(loading)return <Notice tone="loading">正在读取文档索引…</Notice>;
  if(!data)return <Notice tone="warning">未能连接计划书索引。<Retry onClick={reload}/></Notice>;
  const reports=data.filter(i=>i.reportOutcome);
  const matched=reports.filter(i=>i.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <section className="docs-library" aria-label="已交付计划书">
    <div className="docs-tools"><span>{reports.length} 份计划书</span><SearchControl label="搜索计划书" value={query} onChange={v=>{setQuery(v);setLimit(40);}}/></div>
    {!matched.length?<Empty title={query?'没有匹配的计划书':'还没有已交付的计划书'} detail={query?'换个名称试试。':'会议交付后，项目计划书会出现在这里。'}/>:
      <ul className="docs-rows">{matched.slice(0,limit).map(i=><li key={i.id}><Link to={reportLink(i.id)}>
        <span className="docs-glyph"><BookOpenText size={18} aria-hidden="true"/></span><span className="docs-row-text"><b>{i.title}</b><small>{date(i.updatedAt)} · 第 {i.round} 轮</small></span>
        <span className="docs-pill" data-caution={i.reportStale||i.reportOutcome==='unresolved'||undefined}>{i.reportStale?'待更新':i.reportOutcome==='unresolved'?'有待决事项':'已交付'}</span><ArrowRight size={15} aria-hidden="true"/></Link></li>)}</ul>}
    <More total={matched.length} limit={limit} more={()=>setLimit(limit+40)}/>
  </section>;
}
function FileContent({pin,file,reset}:{pin:DeliveryPin;file:ArtifactFile;reset:()=>void}){
  const {data,loading,reload}=useLiveSnapshot(()=>readArtifact(pin,file));
  if(loading)return <Notice tone="loading">正在读取已发布文件…</Notice>;
  if(data?.status==='stale')return <Notice tone="warning">这个文件的发布版本已变化。<Button size="sm" variant="ghost" onClick={reset}>返回文件列表</Button></Notice>;
  if(data?.status!=='ready')return <Notice tone="warning">文件不可用或不支持安全预览。<Retry onClick={reload}/></Notice>;
  if(data.value.kind==='image')return <figure className="docs-image"><img src={data.value.dataUrl} alt={file.path}/><figcaption>{file.path}</figcaption></figure>;
  const plain=/\.txt$/i.test(file.path);
  return <PlanReader title={baseName(file.path)} filename={baseName(file.path)} text={data.value.text} plain={plain}/>;
}
function FileSet({pin,selected}:{pin:DeliveryPin;selected:string|null}){
  const {data,loading,reload}=useLiveSnapshot(()=>readManifest(pin));
  const [,setParams]=useSearchParams();
  const back=()=>setParams(new URL(documentFilesLink(pin),'https://localhost').searchParams);
  if(loading)return <Notice tone="loading">正在核对本版交付清单…</Notice>;
  if(data?.status!=='ready')return <Notice tone="warning">{data?.status==='stale'?'这项交付已换版，未自动打开其他版本。':'暂时无法读取交付清单。'}<Back to={filesHome}>返回全部交付</Back>{data?.status!=='stale'&&<Retry onClick={reload}/>}</Notice>;
  const item=data.value,files=item.files.filter(readableFile),file=selected===null?undefined:files.find(f=>f.path===selected);
  return <><div className="docs-breadcrumb"><Back to={file?documentFilesLink(pin):filesHome}>{file?'文件列表':'全部交付'}</Back><span aria-hidden="true">/</span><span>{item.nodeTitle}</span>
    <Link className={originalLink} to={deliveryLink(pin,'workbench')}>全部源码<ArrowRight size={14} aria-hidden="true"/></Link></div>
    {item.runner==='mock'&&<Notice>回放交付，不代表真实模型输出。</Notice>}
    {selected!==null?(file?<FileContent key={file.path} pin={pin} file={file} reset={back}/>:<Notice tone="warning">所选文件不在可阅读清单中。<Back to={documentFilesLink(pin)}>查看清单</Back></Notice>):
      <section className="docs-library"><div className="docs-tools"><span>{files.length} 个文档和图片</span><small>发布版本 {item.commit.slice(0,8)}</small></div>
      {!files.length?<Empty title="这次交付没有可阅读的文档或图片" detail="代码及其他格式仍保留在「全部源码」。"/>:
        <ul className="docs-rows">{files.map(f=><li key={f.path}><Link to={documentFilesLink(pin,f.path)}><span className="docs-glyph">{f.kind==='image'?<Image size={17}/>:<FileText size={17}/>}</span>
          <span className="docs-row-text"><b>{baseName(f.path)}</b><small>{f.path}</small></span><ArrowRight size={15} aria-hidden="true"/></Link></li>)}</ul>}</section>}
  </>;
}
function Specs({id}:{id:string|null}){
  const {runs,source,reload}=useRunListSource();
  const [query,setQuery]=useState(''),[limit,setLimit]=useState(40);
  if(source==='checking')return <Notice tone="loading">正在读取运行记录…</Notice>;
  if(source!=='live')return <Notice tone="warning">无法核对本机运行记录。<Retry onClick={reload}/></Notice>;
  if(id!==null){const row=runs.find(r=>r.id===id&&!r.recoveryIssue);
    return row?<RunSpec key={id} id={id} title={row.title}/>:<Notice tone="warning">未找到可核对的运行。<Back to="/documents?tab=specs">返回列表</Back></Notice>;}
  const rows=runs.filter(r=>!r.recoveryIssue&&r.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <section className="docs-library"><div className="docs-tools"><span>按运行查看规格</span><SearchControl label="搜索运行规格" value={query} onChange={v=>{setQuery(v);setLimit(40);}}/></div>
    {rows.length?<ul className="docs-rows">{rows.slice(0,limit).map(r=><li key={r.id}><Link to={'/documents?'+new URLSearchParams({tab:'specs',run:r.id})}>
    <span className="docs-glyph"><FileText size={17}/></span><span className="docs-row-text"><b>{r.title}</b><small>{date(r.updatedAt)}</small></span><ArrowRight size={15}/></Link></li>)}</ul>:
    <Empty title={query?'没有匹配的运行':'没有可核对的运行记录'} detail="已写入的运行规格可从这里打开。"/>}
    <More total={rows.length} limit={limit} more={()=>setLimit(limit+40)}/></section>;
}
function Published({params}:{params:URLSearchParams}){
  const {data,loading,reload}=useLiveSnapshot(fetchDeliveryIndex);
  const [query,setQuery]=useState(''),[limit,setLimit]=useState(40);
  if(loading)return <Notice tone="loading">正在读取发布记录…</Notice>;
  if(!data)return <Notice tone="warning">未能连接交付索引。<Retry onClick={reload}/></Notice>;
  if(['runId','nodeId','expectedCommit','expectedRevision','file'].some(k=>params.has(k))){
    const pin=readArtifactPin(params.get('runId')??undefined,params.get('nodeId')??undefined,params);
    if(!pin||params.getAll('runId').length!==1||params.getAll('nodeId').length!==1||params.getAll('file').length>1||!data.items.some(i=>versionKey(i)===versionKey(pin)))return <Notice tone="warning">交付链接已过期或版本不明确。<Back to={filesHome}>返回交付列表</Back></Notice>;
    return <FileSet key={versionKey(pin)} pin={pin} selected={params.get('file')}/>;
  }
  const term=query.trim().toLocaleLowerCase();
  const items=data.items.filter(i=>i.fileCount>0&&(i.runTitle+' '+i.nodeTitle).toLocaleLowerCase().includes(term));
  return <section className="docs-library"><div className="docs-tools"><span>已发布任务</span><SearchControl label="搜索项目或任务" value={query} onChange={v=>{setQuery(v);setLimit(40);}}/></div>
    {data.runner==='mock'&&<Notice>回放记录，不代表真实模型输出。</Notice>}
    {(data.frozenCount>0||data.unavailableCount>0||data.total>data.items.length)&&<Notice>仅显示当前索引中可核对的发布记录。<Link className="underline" to="/runs">查看运行记录</Link></Notice>}
    {!items.length?<Empty title={term?'没有符合条件的交付':'还没有可读取的交付'} detail={term?'换个关键词试试。':'任务发布后，可在这里阅读文档和查看交付图片。'}/>:
      <ul className="docs-rows">{items.slice(0,limit).map(i=><li key={versionKey(i)}><Link to={documentFilesLink(i)}><span className="docs-glyph"><Files size={17}/></span>
        <span className="docs-row-text"><b>{i.nodeTitle}</b><small>{i.runTitle} · {date(i.at)}</small></span><code>{i.commit.slice(0,8)}</code><ArrowRight size={15} aria-hidden="true"/></Link></li>)}</ul>}
    <More total={items.length} limit={limit} more={()=>setLimit(limit+40)}/>
  </section>;
}
export function ProjectDocumentsPage(){
  usePageTitle('项目文档');const [p]=useSearchParams(),files=p.get('tab')==='files',specs=p.get('tab')==='specs';
  return <div className="studio-page docs-page"><h1 className="sr-only">项目文档</h1>
    <nav className="docs-tabs" aria-label="文档分类"><Link aria-current={!files&&!specs?'page':undefined} to="/documents"><BookOpenText size={16}/>项目计划书</Link>
      <Link aria-current={specs?'page':undefined} to="/documents?tab=specs"><FileText size={16}/>运行规格</Link>
      <Link aria-current={files?'page':undefined} to={filesHome}><List size={16}/>交付文件</Link></nav>
    {p.getAll('demo').includes('1')?<Notice>示例回放不读取本机项目文档。</Notice>:
      p.getAll('meeting').length>1||p.getAll('run').length>1||p.getAll('tab').length>1||((files||specs)&&p.has('meeting'))||(!specs&&p.has('run'))||(p.has('meeting')&&!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(p.get('meeting')!))?<Notice tone="warning">无法确定文档。<Back to="/documents">返回列表</Back></Notice>:
      files?<Published params={p}/>:specs?<Specs id={p.get('run')}/>:p.has('meeting')?<MeetingDocument key={p.get('meeting')} id={p.get('meeting')!} fromReview={p.get('from')==='review'}/>:<Plans/>}
  </div>;
}
