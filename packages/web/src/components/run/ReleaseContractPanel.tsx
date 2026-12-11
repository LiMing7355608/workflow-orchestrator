import { useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { Button } from '../ui/Button';
import { ReleaseRegression } from './ReleaseRegression';

const messages = {
  passed: '最终 ZIP 的必过规则均已复验通过。',
  failed: '最终 ZIP 未通过必过规则，即使文件指纹正确也不能视为验收通过。',
  unavailable: '未取得可验证的整包凭证、适用规则或文件。未验证不等于通过。',
  mismatch: '当前 ZIP 与集成凭证不一致，未复验内容。',
  stale: '交付版本已更新，请核对新版。',
  busy: '已有整包复验在运行，请稍后再试。',
};
type Scalar=string|number|boolean|null;
type Result={status:keyof typeof messages;revision?:string;commit?:string;digest?:string;checks?:Array<{
  scenario:string;path:string;field:string;expected:Scalar;actual?:Scalar;blocking:boolean;status:'passed'|'failed'|'unavailable';reason:string;
}>};
const label={passed:'通过',failed:'未通过',unavailable:'未验证'};

export function ReleaseContractPanel({runId,revision,hasBaseline=false}:{runId:string;revision:string;hasBaseline?:boolean}) {
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<Result>();
  async function check(){
    setBusy(true);setResult(undefined);
    try{
      const url='/api/runs/'+encodeURIComponent(runId)+'/release-contract?revision='+encodeURIComponent(revision);
      const reply=await fetch(url,{cache:'no-store'});
      const data:Result=await reply.json();
      if(!Object.hasOwn(messages,data.status))throw new Error('unavailable');
      setResult(data.revision&&data.revision!==revision?{status:'stale'}:data);
    }catch{setResult({status:'unavailable'});}
    finally{setBusy(false);}
  }
  return <section className="space-y-2 rounded-xl border border-line bg-surface p-3" data-release-contract={result?.status??'idle'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><ClipboardCheck className="size-4 text-accent" aria-hidden="true" />最终交付复验</h3>
      <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void check()}>{busy?'正在复验…':'复验冻结规则'}</Button>
    </div>
    <p className="text-xs text-muted">先核对整包指纹，再从 ZIP 读取冻结规则指定的 JSON。不是 Agent 自评，不执行程序，不改变审批或发布状态。</p>
    {result&&<p role="status" className={result.status==='failed'||result.status==='mismatch'?'text-xs text-danger':'text-xs text-ink'}>{messages[result.status]}</p>}
    {result?.checks&&<ul className="space-y-1.5">{result.checks.map((item,i)=><li key={i}>
      <details className="rounded-lg bg-subtle px-2.5 py-2 text-xs [overflow-wrap:anywhere]"><summary className="cursor-pointer font-medium">
        {item.scenario} · {item.blocking?'必过':'仅记录'} · {label[item.status]}
      </summary><p className="mt-1 text-muted"><code>{item.path} · {item.field}</code> · 预期 {JSON.stringify(item.expected)}{item.actual!==undefined?' · 实际 '+JSON.stringify(item.actual):''}</p>
        <p className="text-muted">{item.reason}</p>
      </details>
    </li>)}</ul>}
    {result?.digest && <details className="text-xs text-muted [overflow-wrap:anywhere]"><summary className="cursor-pointer">复验版本凭证</summary>
      <div>交付版本 <code>{revision}</code></div><div>集成提交 <code>{result.commit}</code></div><div>ZIP SHA-256 <code>{result.digest}</code></div>
    </details>}
    {hasBaseline&&<ReleaseRegression runId={runId} revision={revision}/>}
  </section>;
}
