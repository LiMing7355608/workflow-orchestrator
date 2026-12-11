import { useState } from 'react';
import { GitCompareArrows } from 'lucide-react';
import { Button } from '../ui/Button';

type Scalar=string|number|boolean|null;
type Observation={status:'passed'|'failed'|'unavailable';actual?:Scalar;reason:string};
type Proof={status:'passed'|'failed'|'unavailable'|'mismatch';revision?:string;commit?:string;digest?:string};
type Row={key:string;rule:{scenario:string;path:string;field:string;equals:Scalar;blocking:boolean};
  change:'fixed'|'regressed'|'unchanged'|'unverified'|'different'|'added';before?:Observation;after?:Observation;reason?:string;owner?:string};
type Comparison={status:'compared';revision:string;parentRunId:string;baseline:Proof;current:Proof;rows:Row[]};
const messages={unavailable:'未找到可核对的上一版交付。',stale:'交付版本已变化，请刷新后重试。',
  busy:'已有复验进行中，请稍后重试。','no-baseline':'上一版没有冻结验收规则，不生成比较结论。'} as const;
const title={fixed:'已修复',regressed:'新退化',unchanged:'无变化',unverified:'不可比较',different:'规则不同',added:'新增规则'};
const result={passed:'通过',failed:'未通过',unavailable:'未验证'};
const proofStatus={passed:'必过项均通过',failed:'有必过项失败',mismatch:'ZIP 指纹不匹配',unavailable:'未验证'};
const actual=(x?:Observation)=>x?.actual===undefined?'未取得':JSON.stringify(x.actual);

function Version({label,proof}:{label:string;proof:Proof}){
  return <div className="rounded-lg bg-subtle px-2.5 py-2 text-xs [overflow-wrap:anywhere]">
    <strong>{label} · {proofStatus[proof.status]}</strong>
    {proof.digest&&<dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 text-muted">
      <dt>交付版本</dt><dd><code>{proof.revision}</code></dd>
      <dt>集成提交</dt><dd><code>{proof.commit}</code></dd>
      <dt>ZIP SHA-256</dt><dd><code>{proof.digest}</code></dd>
    </dl>}
  </div>;
}

export function ReleaseRegression({runId,revision}:{runId:string;revision:string}) {
  const [busy,setBusy]=useState(false);
  const [state,setState]=useState<Comparison|{status:keyof typeof messages}>();
  const [all,setAll]=useState(false);
  async function compare(){
    setBusy(true);setState(undefined);setAll(false);
    try{
      const url='/api/runs/'+encodeURIComponent(runId)+'/release-regression?revision='+encodeURIComponent(revision);
      const response=await fetch(url,{cache:'no-store'});
      const data:NonNullable<typeof state>=await response.json();
      if(data.status==='compared')setState(data.revision===revision?data:{status:'stale'});
      else if(Object.hasOwn(messages,data.status))setState(data);
      else setState({status:'unavailable'});
    }catch{setState({status:'unavailable'});}
    finally{setBusy(false);}
  }
  const rows=state?.status==='compared'?state.rows:[];
  const changed=rows.filter(row=>row.change!=='unchanged');
  const shown=all?rows:changed;
  return <div className="space-y-2 border-t border-line pt-3" data-release-regression={state?.status??'idle'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="flex items-center gap-1.5 text-sm font-semibold"><GitCompareArrows className="size-4 text-accent" aria-hidden="true" />与上一版对照</h4>
      <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void compare()}>{busy?'正在复验两版…':'复验两版 ZIP'}</Button>
    </div>
    {state&&state.status!=='compared'&&<p role="status" className="text-xs text-muted">{messages[state.status]}</p>}
    {state?.status==='compared'&&<>
      <p role="status" className="text-xs">修复 {rows.filter(row=>row.change==='fixed').length} 项 · 退化 {rows.filter(row=>row.change==='regressed').length} 项 · 不可比较 {rows.filter(row=>row.change==='unverified'||row.change==='different').length} 项</p>
      <details className="space-y-2 text-xs"><summary className="cursor-pointer text-muted">查看两版交付凭证</summary>
        <div className="grid gap-2 md:grid-cols-2"><Version label="上一版" proof={state.baseline}/><Version label="当前版" proof={state.current}/></div>
      </details>
      {rows.length>changed.length&&<Button size="sm" variant="secondary" onClick={()=>setAll(x=>!x)}>{all?'只看变化':'显示全部规则'}</Button>}
      {shown.length===0&&<p className="text-xs text-muted">可比较的规则没有状态变化。</p>}
      <ul className="space-y-1.5">{shown.map(row=><li key={row.key} data-release-change={row.change}>
        <details className="rounded-lg border border-line px-2.5 py-2 text-xs [overflow-wrap:anywhere]">
          <summary className="cursor-pointer font-medium">{row.rule.scenario} · <span className={row.change==='regressed'?'text-danger':row.change==='fixed'?'text-success':'text-muted'}>{title[row.change]}</span> · {row.rule.blocking?'必过':'仅记录'}</summary>
          <p className="my-1 text-muted"><code>{row.rule.path} · {row.rule.field}</code> · 预期 {JSON.stringify(row.rule.equals)}</p>
          {row.reason&&<p className="my-1 text-muted">{row.reason}</p>}
          <div className="grid gap-2 sm:grid-cols-2">{([['上一版',row.before],['当前版',row.after]] as const).map(([name,observation])=>{
            return <div key={name} className="rounded-lg bg-subtle p-2"><strong>{name} · {observation?result[observation.status]:'未验证'}</strong>
              {observation&&<p>实际 {actual(observation)} · {observation.reason}</p>}</div>;
          })}</div>
          {row.change==='regressed'&&row.owner&&<details className="mt-2">
            <summary className="cursor-pointer font-medium text-accent">查看返工草稿</summary>
            <p className="my-1 text-muted">按冻结规则声明的交付文件定位节点，不判定个人责任，也不会自动派发。</p>
            <a className="font-medium text-accent underline" href={'?view=graph&node='+encodeURIComponent(row.owner)}>打开对应节点</a>
            <textarea readOnly aria-label="返工草稿" rows={4} className="mt-1 w-full rounded border border-line bg-surface p-2"
              value={`请核查「${row.rule.scenario}」退化。\n文件：${row.rule.path} · 字段：${row.rule.field}\n预期：${JSON.stringify(row.rule.equals)}；上一版：${actual(row.before)}；当前版：${actual(row.after)}。\n当前集成提交：${state.current.commit} · ZIP SHA-256：${state.current.digest}\n修复后请用原冻结规则重新验收。`}/>
          </details>}
        </details>
      </li>)}</ul>
    </>}
  </div>;
}
