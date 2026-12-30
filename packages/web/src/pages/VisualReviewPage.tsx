import { useEffect,useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { fetchRunDetail } from '../lib/api';
import { nodeWorkbenchLink } from '../lib/delivery-library';
import type { WorkflowRunDetail } from '../types/workflow';
import { Notice } from '../components/ui/Workspace';
import { VisualReviewPanel } from '../components/run/VisualReviewPanel';

export function VisualRunReview({runId}:{runId:string}){
  const [params,setParams]=useSearchParams(),[run,setRun]=useState<WorkflowRunDetail|null>(),[retry,setRetry]=useState(0);
  useEffect(()=>{const a=new AbortController();setRun(undefined);fetchRunDetail(runId,a.signal).then(r=>{if(!a.signal.aborted)setRun(r?.id===runId?r:null);},()=>{if(!a.signal.aborted)setRun(null);});return()=>a.abort();},[runId,retry]);
  if(run===undefined || (run!==null&&run.id!==runId))return <Notice tone="loading">正在读取当前运行的交付节点…</Notice>;
  if(!run||run.recoveryIssue)return <Notice tone="warning">暂时不能核对交付版本。 <button onClick={()=>setRetry(n=>n+1)}>重新读取</button></Notice>;
  const nodes=run.nodes.filter(n=>nodeWorkbenchLink(run,n));
  if(!nodes.length)return <Notice>尚无已发布的节点交付。节点交付后即可查看图片，无须等待最终签收。</Notice>;
  const trialCandidate=run.conditionalDelivery?nodes.find(n=>n.publishedCommit===run.conditionalDelivery?.sourceCommit):undefined;
  const explicit=['nodeId','expectedRevision','expectedCommit'].some(k=>params.has(k));
  const selected=explicit?nodes.find(n=>params.getAll('nodeId').length===1 && params.get('nodeId')===n.id &&
    params.getAll('expectedRevision').length===1 && params.get('expectedRevision')===n.delivery?.revision &&
    params.getAll('expectedCommit').length===1 && params.get('expectedCommit')===n.publishedCommit):trialCandidate??(nodes.length===1?nodes[0]:undefined);
  return <><label className="vr-run-pick">交付节点<select value={selected?.id??''} onChange={e=>{
    const n=nodes.find(n=>n.id===e.target.value);if(n?.delivery&&n.publishedCommit)setParams({runId,visual:'1',nodeId:n.id,expectedRevision:n.delivery.revision,expectedCommit:n.publishedCommit});
  }}><option value="" disabled>选择要评审的交付…</option>{nodes.map(n=><option key={n.id} value={n.id}>{n.title}</option>)}</select></label>
  {trialCandidate&&selected?.id!==trialCandidate.id&&trialCandidate.delivery&&trialCandidate.publishedCommit&&<button type="button" className="text-sm text-accent" onClick={()=>setParams({runId,visual:'1',nodeId:trialCandidate.id,expectedRevision:trialCandidate.delivery!.revision,expectedCommit:trialCandidate.publishedCommit!})}>查看冻结候选的实机截图</button>}
  {selected?.delivery&&selected.publishedCommit?<VisualReviewPanel key={JSON.stringify([runId,selected.id,selected.publishedCommit,selected.delivery.revision])}
    pin={{runId,nodeId:selected.id,commit:selected.publishedCommit,revision:selected.delivery.revision}} messages={run.conversation} closed={run.status==='completed'} paused={run.status==='paused'}/>:
    <Notice>{explicit?'指定的交付已经变化，不会切换到其他版本。':'请选择交付节点查看真实图片。'}</Notice>}</>;
}
