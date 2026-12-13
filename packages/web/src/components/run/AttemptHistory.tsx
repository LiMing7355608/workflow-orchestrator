import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { matchingFailedAttempt } from '../../lib/failure-location';
import { NodeRetryPreviewButton } from './NodeRetryPreview';

type Row={number:number;startedAt:string;finishedAt?:string;agentId?:string;scope:'running'|'published'|'rejected'|'interrupted'|'failed'|'unbound';commit?:string};
type List={attempts:Row[];recovery:{mode:'native-eligible'|'fresh';reason:string;agentId?:string;sessionId?:string}};
type Patch={scope:string;source?:string;comparison:{baseCommit:string;commit:string};files:string[];diff:string};
const labels={running:'执行中',published:'已发布',rejected:'未通过的候选',interrupted:'已中断',failed:'失败',unbound:'无绑定提交'};
const select='rounded-lg border border-line bg-surface px-2 py-1 text-xs';
async function read<T>(path:string,signal:AbortSignal):Promise<T>{
  const r=await fetch(path,{signal}); if(!r.ok)throw Error('读取失败'); return r.json() as Promise<T>;
}
export function AttemptHistory({runId,nodeId,revision,failure,historyOnly=false}:{runId:string;nodeId:string;revision:string;failure?:{at?:string};historyOnly?:boolean}) {
  const failureView=Boolean(failure), failureAt=failure?.at;
  const [open,setOpen]=useState(failureView),[list,setList]=useState<List>(),[unavailable,setUnavailable]=useState(false);
  const [left,setLeft]=useState(0),[right,setRight]=useState(0),[loadedPatch,setPatch]=useState<{key:string; value:Patch|null}>(),[reload,setReload]=useState(0);
  const base='/api/runs/'+encodeURIComponent(runId)+'/nodes/'+encodeURIComponent(nodeId)+'/attempts';
  useEffect(()=>{
    if(!open)return;const controller=new AbortController();setList(undefined);setUnavailable(false);
    void read<List>(base,controller.signal).then(value=>{if(!controller.signal.aborted){setList(value);setRight(n=>value.attempts.some(a=>a.number===n)?n:failureView?(matchingFailedAttempt(value.attempts,failureAt)??0):value.attempts.at(-1)?.number??0);}},
      ()=>{if(!controller.signal.aborted)setUnavailable(true);});
    return ()=>controller.abort();
  },[base,open,revision,reload,failureView,failureAt]);
  const compare=!failureView&&!!left&&left<right;
  const patchPath = base+(compare?'/compare?from='+left+'&to='+right:'/'+right+'/diff');
  const patchKey = JSON.stringify([patchPath,revision,reload]);
  const patch = loadedPatch?.key === patchKey ? loadedPatch.value : undefined;
  useEffect(()=>{
    if(!list||!right||!open)return;
    const ctrl=new AbortController();
    void read<Patch>(patchPath,ctrl.signal).then(
      value=>{if(!ctrl.signal.aborted)setPatch({key:patchKey,value});},
      ()=>{if(!ctrl.signal.aborted)setPatch({key:patchKey,value:null});});
    return ()=>ctrl.abort();
  },[patchPath,patchKey,list,right,open]);
  const shown=patch?.diff.slice(0,128_000).split('\n',2000).join('\n');
  return <details open={open} data-attempt-history data-failed-attempt={failureView&&right>0 ? right : undefined} className="rounded-xl border border-line bg-surface p-3 text-xs" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">{failureView ? '失败轮次与保存的差异' : (historyOnly ? '执行轮次与版本差异' : '执行轮次 · 版本对比与会话恢复')}</summary>
    {open&&<div className="mt-3 space-y-3" aria-live="polite">
      {!list&&<p>{unavailable?'无法读取轮次记录。':'正在读取轮次…'} {unavailable&&<button onClick={()=>setReload(x=>x+1)}>重试</button>}</p>}
      {list&&<>
        {!list.attempts.length?<p>没有记录到执行轮次。</p>:<>
          {failureView ? (right>0 && <p className="font-medium">第 {right} 次 · {labels[list.attempts.find(r=>r.number===right)!.scope]}</p>) : <div className="flex flex-wrap gap-2">
          <label>查看轮次 <select className={select} value={right} onChange={e=>{setRight(+e.target.value);setLeft(0);}}>{right===0&&<option value={0}>选择记录</option>}{list.attempts.map(r=><option key={r.number} value={r.number}>第 {r.number} 次 · {labels[r.scope]}</option>)}</select></label>
          <label>对比起点 <select className={select} value={left} onChange={e=>setLeft(+e.target.value)}>
            <option value={0}>本轮基线</option>
            {list.attempts.filter(a=>a.scope==='published'&&a.number<right&&list.attempts.find(r=>r.number===right)?.scope==='published').map(a=><option key={a.number} value={a.number}>第 {a.number} 次发布</option>)}
          </select></label></div>}
          {failureView && !matchingFailedAttempt(list.attempts,failureAt) && <p className="text-muted">未找到与这次失败对应的唯一轮次，不会套用其他轮次的差异。</p>}
          {right>0 && <><p>{compare?'两个已发布提交之间的直接差异。':'该轮次自己的基线与提交之间的差异，不代表验收通过。'}</p>
          {patch===undefined?<p>正在读取…</p>:patch===null?<p>没有可核实的版本差异；这不等于没有修改。</p>:<>
            <p><code title={patch.comparison.baseCommit}>{patch.comparison.baseCommit.slice(0,10)}</code> → <code title={patch.comparison.commit}>{patch.comparison.commit.slice(0,10)}</code> · {patch.files.length} 个文件 {patch.source==='legacy-bound'?'· 唯一匹配的旧版提交记录':''}</p>
            <pre className="max-h-56 overflow-auto rounded-lg bg-subtle p-2 text-xs">{shown||'这两个提交之间没有文本差异。'}</pre>
            {shown!==patch.diff&&<p className="text-muted">仅展示前 128,000 个字符或 2,000 行；展示截断不会改变保存的原始差异。</p>}</>}</>}
        </>}
        {!failureView && !historyOnly && <div className="space-y-1 border-t border-line pt-2"><strong>恢复当前节点</strong><p className="text-muted">仅针对节点当前绑定的客户端，不会续接上方选中的历史轮次。</p><p>{list.recovery.reason}</p>
          {list.recovery.mode==='native-eligible'&&<><p>当前客户端：{list.recovery.agentId}</p><NodeRetryPreviewButton runId={runId} nodeId={nodeId}/></>}
          <Link to="/new" className="text-accent underline">新开独立运行</Link><p className="text-muted">以上差异只读。新开运行请选独立目录；不会将原项目回滚到历史版本。</p>
        </div>}
      </>}
    </div>}
  </details>;
}
