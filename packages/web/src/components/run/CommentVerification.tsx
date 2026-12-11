import {useState} from 'react';
import {reviewDiffComment,saveReworkTicket,type DiffComment,type DiffReviewTarget,type ReviewReworkTicket} from '../../lib/api';
import {Badge} from '../ui/Badge';
import {Button} from '../ui/Button';

export function CommentVerification({runId,nodeId,target,ticket,comments,reload}:{
  runId:string;nodeId:string;target:DiffReviewTarget|null;ticket:ReviewReworkTicket|null;comments:DiffComment[];reload:()=>Promise<void>;
}){
  const [chosen,setChosen]=useState<{id:string;decision:'verify'|'reopen';attempt:number;commit:string;expectedReviewId:string|null}>();
  const [kind,setKind]=useState<'manual'|'test'>('manual'),[evidence,setEvidence]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const [picked,setPicked]=useState<string[]>([]),[preview,setPreview]=useState(false);
  const canQueue=(c:DiffComment)=>Boolean(target&&c.handedOffAt&&c.originAttempt&&c.originAttempt<=target.attempt&&c.agentId===target.agentId&&c.reviewStatus!=='verified');
  const selected=comments.filter(c=>picked.includes(c.id)&&canQueue(c));
  async function queue(){
    if(!target||ticket||busy||!preview||!selected.length)return;
    setBusy(true);setNotice('');
    try{
      await saveReworkTicket(runId,nodeId,target,selected.map(c=>c.id));
      setPreview(false);setPicked([]);await reload();setNotice('返工单已保存。请在准备好后手动重跑该节点。');
    }catch(e){setNotice(e instanceof Error?e.message:'未能生成返工单。');await reload().catch(()=>{});}
    finally{setBusy(false);}
  }
  function pick(c:DiffComment,decision:'verify'|'reopen'){
    if(!target)return;setChosen({id:c.id,decision,attempt:target.attempt,commit:target.commit,expectedReviewId:c.reviews?.at(-1)?.id??null});
    setKind('manual');setEvidence('');setNotice('');
  }
  async function send(){
    if(!target||!chosen||busy||evidence.trim().length<8)return;
    if(target.attempt!==chosen.attempt||target.commit!==chosen.commit){setNotice('显示的版本已变化，请重新查看。');return;}
    setBusy(true);setNotice('');
    try{
      await reviewDiffComment(runId,nodeId,chosen.id,{attempt:chosen.attempt,baseCommit:target.baseCommit,commit:chosen.commit,
        decision:chosen.decision,evidenceKind:kind,evidence:evidence.trim(),expectedReviewId:chosen.expectedReviewId});
      await reload();setChosen(undefined);setEvidence('');setNotice('已记录本条批注的人工复验结论。没有修改运行审批。');
    }catch(e){setNotice(e instanceof Error?e.message:'复验未提交。');await reload().catch(()=>{});}
    finally{setBusy(false);}
  }
  return <section className="space-y-2 rounded-xl border border-line p-3" aria-label="逐条返工复验" data-comment-verification>
    <h4 className="font-semibold">逐条返工复验</h4>
    <p className="text-xs text-muted">{target?'当前发布：第 '+target.attempt+' 轮 · '+target.commit.slice(0,10):'当前没有可复验的已发布轮次快照。'} 每条意见单独确认，整组测试通过不会替你关闭意见。</p>
    <ul className="space-y-2">{comments.map(c=>{
      const last=c.reviews?.at(-1),verified=Boolean(target&&last?.decision==='verify'&&last.attempt===target.attempt&&last.commit===target.commit&&last.baseCommit===target.baseCommit&&c.agentId===target.agentId);
      const status=verified?'本轮已验证':last?.decision==='verify'?'旧版已验证，本轮待复验':last?.decision==='reopen'?'已重开':'待复验';
      const eligible=Boolean(target&&c.originAttempt&&target.attempt>c.originAttempt&&target.commit!==c.commit&&target.agentId===c.agentId);
      return <li key={c.id} className="rounded-lg bg-subtle p-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2"><Badge tone={verified?'green':'amber'}>{status}</Badge>
          <span className="font-mono">{c.path} · {c.newLine?'新 '+c.newLine:'旧 '+c.oldLine} 行</span></div>
        <p className="whitespace-pre-wrap">{c.text}</p>
        {canQueue(c)&&!ticket&&<label className="flex items-center gap-1"><input type="checkbox" checked={picked.includes(c.id)}
          disabled={busy||preview||(!picked.includes(c.id)&&picked.length>=5)}
          onChange={e=>setPicked(p=>e.target.checked?[...p,c.id]:p.filter(id=>id!==c.id))}/>加入下一轮返工单</label>}
        <p className="text-muted">来源：{c.originAttempt?'第 '+c.originAttempt+' 轮':'原轮次未绑定'} · {c.commit.slice(0,10)} · {c.agentId}</p>
        {c.reviews?.length?<details><summary className="cursor-pointer">复验记录（{c.reviews.length}）</summary>
          <ol>{c.reviews.map(r=><li key={r.id} className="my-1 [overflow-wrap:anywhere]">
            <strong>{r.decision==='verify'?'人工验证':'重新打开'}</strong> · {r.reviewer} · 第 {r.attempt} 轮 · {r.commit.slice(0,10)} · {new Date(r.at).toLocaleString()}
            <p className="whitespace-pre-wrap">{r.evidenceKind==='test'?'测试记录引用':'人工复验记录'}：{r.evidence}</p>
          </li>)}</ol></details>:null}
        {eligible?<div className="mt-1 flex gap-1">{!verified&&<Button size="sm" variant="secondary" disabled={busy} onClick={()=>pick(c,'verify')}>记录本轮验证</Button>}
          {last?.decision==='verify'&&<Button size="sm" variant="secondary" disabled={busy} onClick={()=>pick(c,'reopen')}>重新打开</Button>}</div>:
          <small className="text-muted">需原 Agent 在后续轮次发布新提交，并保留两轮差异。</small>}
        {chosen?.id===c.id&&eligible&&<form className="mt-2 space-y-2" onSubmit={e=>{e.preventDefault();void send();}}>
          <label className="block">证据类型 <select value={kind} disabled={busy} onChange={e=>setKind(e.target.value as typeof kind)}>
            <option value="manual">人工复验记录</option><option value="test">测试记录引用</option></select></label>
          <label className="block">复验依据（必填）
            <textarea aria-label="复验依据" className="block w-full rounded-lg border border-line bg-surface p-2" rows={2} maxLength={800}
              value={evidence} onChange={e=>setEvidence(e.target.value)} disabled={busy} placeholder="写明测试记录编号和结果，或人工操作、预期与实际结果。" /></label>
          <p className="text-muted">仅保存你的复验记录，不会执行输入的命令或授予发布批准。</p>
          <Button size="sm" type="submit" disabled={busy||evidence.trim().length<8}>{chosen.decision==='verify'?'确认此条已验证':'确认重新打开'}</Button>
          <Button size="sm" type="button" variant="secondary" disabled={busy} onClick={()=>setChosen(undefined)}>取消</Button>
        </form>}
      </li>;})}</ul>
    {target&&ticket?<p className="text-xs text-muted" role="status">第 {ticket.attempt} 轮返工单已登记 · {ticket.commentIds.length} 条。不会自动重跑。</p>:
      target&&selected.length>0&&<div className="space-y-2 rounded-lg bg-subtle p-2.5 text-xs">
        {!preview?<Button size="sm" variant="secondary" onClick={()=>setPreview(true)}>预览返工单（{selected.length} 条）</Button>:<>
          <p>第 {target.attempt+1} 轮 · 原 Agent {target.agentId}。确认只保存，不会立即运行。</p>
          <ol className="list-decimal space-y-1 pl-4">{selected.map(c=><li key={c.id}>{c.path}：{c.text}</li>)}</ol>
          <Button size="sm" disabled={busy} onClick={()=>void queue()}>确认生成返工单</Button>{' '}
          <Button size="sm" variant="secondary" disabled={busy} onClick={()=>setPreview(false)}>返回修改</Button>
        </>}
      </div>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
