import { useEffect,useState } from 'react';
import { AppWindow,Download,Image,Play,Square,RefreshCw,Copy } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Notice } from '../components/ui/Workspace';
import { Card } from '../components/ui/Card';
import { operation } from '../lib/api';
type Artifact={pin:string;artifactPath:string;outputDir:string};
type Desktop={available:boolean;pin?:string;plan?:{supported:boolean;strategyLabel:string;reason?:string};artifact?:Artifact;busy?:boolean;message?:string};
type Entry={path:string;bytes:number;sha256:string};
type Runtime={state:string;sessionId?:string;url?:string;error?:string;stale?:boolean;logs?:{source:string;text:string}[]};
type Showcase={available:boolean;message?:string;pin?:string;version?:string;sourceCommit?:string;screenshots?:Entry[];files?:Entry[];desktop?:Desktop;runtime?:Runtime};
const base=(id:string)=>'/api/runs/'+encodeURIComponent(id);
function useRefresh<T>(url:string,period?:number){
 const [value,setValue]=useState<T>(),[error,setError]=useState('');
 const load=()=>operation<T>(url,'GET').then(v=>{setValue(v);setError('');}).catch(e=>setError(e instanceof Error?e.message:'无法读取'));
 useEffect(()=>{void load();if(!period)return;const i=setInterval(()=>void load(),period);return()=>clearInterval(i)},[url,period]);
 return {value,error,load,setValue};
}
function DesktopPackage({id,original,value,onRefresh}:{id:string;original?:boolean;value?:Desktop;onRefresh:()=>void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const portable=typeof document!=='undefined'&&!!document.querySelector('meta[name="workflow-portable-showcase"]');
 const artifact=value?.artifact?.pin===value?.pin?value?.artifact:undefined;
 const endpoint=base(id)+(original?'/conditional-desktop':'/showcase/desktop');
 async function pack(){if(!value?.pin||!value.plan?.supported||busy)return;setBusy(true);setError('');try{
  const d=await operation<Desktop>(endpoint,'POST',{pin:value.pin,approved:true});if(!d.artifact||d.pin!==value.pin)throw Error('没有匹配的桌面包回执');onRefresh();
 }catch(e){setError(e instanceof Error?e.message:'打包未确认。')}finally{setBusy(false)}}
 async function openDesktop(){if(!portable||!artifact||!value?.pin||busy)return;setBusy(true);setError('');try{
   const r=await operation<{launched:boolean}>(endpoint+'/open','POST',{pin:value.pin,approved:true});if(!r.launched)throw Error('未确认打开桌面程序。');
 }catch(e){setError(e instanceof Error?e.message:'桌面程序未启动。');onRefresh();}finally{setBusy(false)}}
 return <Card className="p-4 space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><div className="flex gap-2 items-center"><AppWindow className="size-5 text-accent"/><strong>Windows 桌面应用</strong></div><Button size="sm" disabled={busy||value?.busy||!value?.plan?.supported} onClick={()=>void(portable&&artifact?openDesktop():pack())}>{portable&&artifact?<Play className="size-4"/>:<Download className="size-4"/>}{busy?(portable&&artifact?'启动中…':'打包中…'):portable&&artifact?'运行桌面端':'一键打包'}</Button></div>
 {value?.plan?.supported?<p className="text-xs text-muted">离线 EXE 与配套资源目录；需要本机 Python 及已锁定依赖，不联网安装。</p>:<p className="text-xs text-muted">{value?.plan?.reason??value?.message??'正在核对本机打包环境。'}</p>}
 {artifact&&<div className="rounded-lg border border-line bg-subtle/40 p-2"><p className="text-sm font-medium text-success">Windows EXE 已生成</p><p className="break-all text-xs">{artifact.artifactPath}</p><div className="flex gap-2"><Button variant="ghost" size="sm" onClick={()=>void navigator.clipboard.writeText(artifact.artifactPath)}><Copy className="size-3"/>复制启动路径</Button></div><p className="text-xs text-muted">双击该 EXE；复制时请保留整个资源目录。</p></div>}
 {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}</Card>;
}
export function ConditionalDesktopPackage({runId}:{runId:string}){
 const r=useRefresh<Desktop>(base(runId)+'/conditional-desktop');return <DesktopPackage id={runId} original value={r.value} onRefresh={()=>void r.load()}/>;
}
export function ShowcasePanel({runId,mode}:{runId:string;mode:'runtime'|'files'|'visual'}){
 const route=base(runId)+'/showcase';const r=useRefresh<Showcase>(route,mode==='runtime'?2000:undefined);const d=r.value;
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[selected,setSelected]=useState(''),[text,setText]=useState('');
 async function start(){if(!d?.pin||busy)return;setBusy(true);setError('');try{const runtime=await operation<Runtime>(route+'/runtime/start','POST',{pin:d.pin,approved:true});r.setValue({...d,runtime});void r.load();}catch(e){setError(e instanceof Error?e.message:'展示预览未启动。')}finally{setBusy(false)}}
 async function stop(){if(!d?.runtime?.sessionId||busy)return;setBusy(true);setError('');try{const runtime=await operation<Runtime>(route+'/runtime/stop','POST',{sessionId:d.runtime.sessionId});r.setValue({...d,runtime});void r.load();}catch(e){setError(e instanceof Error?e.message:'停止未确认。')}finally{setBusy(false)}}
 async function read(p:string){if(!d?.pin||!p)return;setSelected(p);setError('');setText('');try{const v=await operation<{text:string}>(route+'/source?'+new URLSearchParams({pin:d.pin,path:p}),'GET');setText(v.text)}catch(e){setError(e instanceof Error?e.message:'无法读取展示源码')} }
 if(!d)return <Notice tone={r.error?'warning':'loading'}>{r.error||'正在核对展示优化版…'}</Notice>;
 if(!d.available)return <Notice tone="warning">{d.message}<Button size="sm" variant="ghost" onClick={()=>void r.load()}><RefreshCw className="size-3"/>刷新</Button></Notice>;
 return <div className="space-y-3"><Card className="p-3"><div className="flex items-center justify-between gap-3"><strong>{d.version} · 展示优化版</strong><span className="text-xs text-accent">后续独立版本</span></div><p className="text-xs text-muted">基于原交付 {d.sourceCommit?.slice(0,8)} · 新源码与证据独立校验，不改变原运行记录。</p></Card>
 {mode==='runtime'&&<><Card className="p-4 space-y-2"><div className="flex justify-between items-center gap-2"><div className="flex items-center gap-2"><AppWindow className="size-5 text-accent"/><strong>实时预览</strong><span className="text-xs text-muted">{d.runtime?.state==='running'?'运行中':d.runtime?.state==='starting'?'启动中':'待启动'}</span></div>{d.runtime?.sessionId&&(d.runtime.state==='starting'||d.runtime.state==='running')?<Button size="sm" variant="secondary" onClick={()=>void stop()} disabled={busy}><Square className="size-3"/>停止</Button>:<Button size="sm" onClick={()=>void start()} disabled={busy}><Play className="size-3"/>运行展示版</Button>}</div>
 <p className="text-xs text-muted">仅本机独立端口、模拟数据，不使用原交付数据库。</p>
 {d.runtime?.state==='starting'&&<p className="text-xs text-muted">{d.runtime.logs?.at(-1)?.text??'正在初始化隔离运行环境与模拟数据，请稍候…'}</p>}
 {d.runtime?.state==='running'&&d.runtime.url&&/^http:\/\/127\.0\.0\.1:\d+\/$/.test(d.runtime.url)&&<><a href={d.runtime.url} target="_blank" rel="noreferrer" className="text-sm text-accent">独立预览地址：{d.runtime.url}</a><iframe className="w-full rounded-lg border border-line" style={{height:650}} title="展示优化版实时预览" src={d.runtime.url} sandbox="allow-scripts allow-same-origin allow-forms" /></>}
 {d.runtime?.stale&&<p className="text-xs text-muted">上一展示快照仍在运行，请停止后重新打开当前版本。</p>}{d.runtime?.error&&<p className="text-sm text-red-600">{d.runtime.error}</p>}</Card><DesktopPackage id={runId} value={d.desktop} onRefresh={()=>void r.load()}/></>}
 {mode==='visual'&&<div className="grid gap-4 md:grid-cols-2">{d.screenshots?.map(f=><Card key={f.path} className="p-3 space-y-2"><img className="w-full rounded-lg object-contain" src={route+'/image?'+new URLSearchParams({pin:d.pin!,path:f.path})} alt={'独立展示优化版真实截图 '+f.path.split('/').at(-1)}/><div className="flex items-center gap-2 text-xs text-muted"><Image className="size-4"/><span>{f.path.split('/').at(-1)} · {f.sha256.slice(0,8)}</span></div></Card>)}</div>}
 {mode==='files'&&<Card className="p-3 space-y-2"><strong>展示源码 · {d.files?.length??0} 个文件</strong><select className="w-full border border-line rounded-md bg-surface px-2 py-2 text-sm" value={selected} onChange={e=>void read(e.target.value)}><option value="">选择文件</option>{d.files?.filter(f=>/\.(?:md|txt|json|py|js|mjs|ts|tsx|css|html|bat|cmd|sql|yaml|yml)$/i.test(f.path)).map(f=><option key={f.path}>{f.path}</option>)}</select><pre className="max-h-96 overflow-auto whitespace-pre-wrap text-xs">{text}</pre></Card>}
 {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}</div>;
}