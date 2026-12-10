import { Plus, Trash2 } from 'lucide-react';
import type { AcceptanceCase,ArtifactScalar } from '../../types/workflow';
import { Button } from '../ui/Button';

export type AcceptanceCaseDraft={id:number;scenario:string;path:string;field:string;expected:string;blocking:boolean};
export function parseAcceptanceCases(drafts:AcceptanceCaseDraft[]):{cases:AcceptanceCase[];error?:string}{
  const cases:AcceptanceCase[]=[];
  const seen=new Set<string>();
  for(const [index,draft] of drafts.entries()){
    const scenario=draft.scenario.trim(),path=draft.path.trim(),field=draft.field.trim();
    const error=(s:string)=>({cases:[],error:'用例 '+(index+1)+'：'+s});
    if(!scenario||!path||!field||!draft.expected.trim())return error('请填完场景、文件、字段和预期。');
    if(!/\.json$/i.test(path)||path.split('/').some(p=>!p||p==='.'||p==='..'||/[<>:"\\|?*]/.test(p)))
      return error('请使用项目内的相对 JSON 路径，例如 checks/result.json。');
    let equals:ArtifactScalar;
    try{
      const parsed:unknown=JSON.parse(draft.expected);
      if(parsed!==null&&typeof parsed!=='string'&&typeof parsed!=='boolean'&&typeof parsed!=='number')return error('预期须为数字、带双引号的字符串、布尔值或 null。');
      if((typeof parsed==='number'&&!Number.isFinite(parsed))||(typeof parsed==='string'&&parsed.length>256)) return error('预期值过长或不是有限数值。');
      equals=parsed;
    }catch{return error('请输入 JSON 值，例如 220、"DIVIDE_BY_ZERO"、true 或 null。');}
    const key=JSON.stringify([path.toLowerCase(),field]);
    if(seen.has(key))return error('同一个文件字段只能配置一次。');
    seen.add(key);
    cases.push({scenario,path,field,equals,blocking:draft.blocking});
  }
  return {cases};
}
export function AcceptanceCaseEditor({drafts,onChange,onAdd,error}:{
  drafts:AcceptanceCaseDraft[];onChange:(drafts:AcceptanceCaseDraft[])=>void;onAdd:()=>void;error?:string;
}){
  const patch=(id:number,update:Partial<AcceptanceCaseDraft>)=>onChange(drafts.map(d=>d.id===id?{...d,...update}:d));
  return <section data-acceptance-editor className="rounded-xl border border-line bg-surface p-3" aria-label="验收用例卡">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-xs font-semibold text-ink">验收用例卡{drafts.length>0?' · '+drafts.length:''}</h3>
      <Button type="button" size="sm" variant="secondary" onClick={onAdd} disabled={drafts.length>=8}><Plus className="size-3" aria-hidden="true" />添加用例</Button>
    </div>
    <p className="mt-1 text-[11px] leading-5 text-muted">创建后冻结。系统只核对 Git 提交中指定 JSON 字段，不自行执行场景，也不能证明应用已运行。用例会启用交付文件检查。</p>
    <div className="mt-2 space-y-2">
      {drafts.map((d,i)=><fieldset key={d.id} data-acceptance-case className="min-w-0 rounded-lg border border-line px-2.5 pb-2.5">
        <legend className="px-1 text-[11px] font-semibold">用例 {i+1}</legend>
        <div className="grid min-w-0 gap-2 text-[11px]">
          <label className="grid min-w-0 gap-0.5">输入或场景
            <input className="studio-control" value={d.scenario} maxLength={200} placeholder="例如 200 + 10%" onChange={e=>patch(d.id,{scenario:e.target.value})}/></label>
          <label className="grid min-w-0 gap-0.5">JSON 交付文件
            <input className="studio-control" value={d.path} maxLength={240} placeholder="checks/result.json" onChange={e=>patch(d.id,{path:e.target.value})}/></label>
          <label className="grid min-w-0 gap-0.5">顶层字段
            <input className="studio-control" value={d.field} maxLength={100} placeholder="result" onChange={e=>patch(d.id,{field:e.target.value})}/></label>
          <label className="grid min-w-0 gap-0.5">预期结果（JSON 值）
            <input className="studio-control" value={d.expected} maxLength={512} placeholder='220 或 "DIVIDE_BY_ZERO"' onChange={e=>patch(d.id,{expected:e.target.value})}/></label>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1">
          <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={d.blocking} onChange={e=>patch(d.id,{blocking:e.target.checked})}/>未通过时阻断交付</label>
          <Button size="sm" type="button" variant="ghost" aria-label={'删除用例 '+(i+1)} onClick={()=>onChange(drafts.filter(item=>item.id!==d.id))}><Trash2 className="size-3" aria-hidden="true"/></Button>
        </div>
      </fieldset>)}
    </div>
    {error&&<p role="status" className="mt-2 text-xs text-danger">{error}</p>}
  </section>;
}