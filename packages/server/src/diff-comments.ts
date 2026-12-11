import {randomUUID} from 'node:crypto';
import {journalAttempts} from './attempt-history.js';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {OrchestratorEvent,RunFacts} from '@orchestrator/core';
import type {RunStore} from './store.js';
import type {ArtifactStore} from './artifacts.js';

const sha=z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);
const version=z.object({baseCommit:sha,commit:sha});
const draftSchema=version.extend({lineIndex:z.number().int().min(0),text:z.string().trim().min(1).max(1500)}).strict();
const sendSchema=version.extend({commentIds:z.array(z.string().uuid()).min(1).max(12)}).strict();
type Anchor={lineIndex:number;path:string;oldLine?:number;newLine?:number};
const proofSchema=version.extend({attempt:z.number().int().positive(),decision:z.enum(['verify','reopen']),
  evidenceKind:z.enum(['manual','test']),evidence:z.string().trim().min(8).max(800),expectedReviewId:z.string().uuid().nullable()}).strict();
type Target=z.infer<typeof version>&{attempt:number;agentId:string};
type Proof=Omit<z.infer<typeof proofSchema>,'expectedReviewId'>&{id:string;reviewer:string;at:string;previousId:string|null};
type Comment=Anchor&{id:string;agentId:string;baseCommit:string;commit:string;at:string;text:string;handedOffAt?:string;originAttempt?:number;reviews?:Proof[]};
type Ticket={id:string;agentId:string;attempt:number;commit:string;commentIds:string[];reviewIds:(string|null)[];at:string};
const ticketSchema=version.extend({attempt:z.number().int().positive(),commentIds:z.array(z.string().uuid()).min(1).max(5)}).strict();
type Mark={kind:'draft';comment:Comment}|{kind:'handoff';agentId:string;ids:string[]}|{kind:'review';commentId:string;proof:Proof}|{kind:'ticket';ticket:Ticket};
type Entry=Extract<OrchestratorEvent,{type:'node.message'}>&{diffReview?:Mark};
type Params={id:string;nodeId:string};
const reject=(message:string)=>({error:'diff_review_unavailable',message});

// Display-only path, never passed to a filesystem or shell. Decodes Git octal quoting.
function pathName(raw:string,prefix:string){
  let value=raw.replace(/\t.*$/,'');
  if(value.startsWith('"')){
    if(!value.endsWith('"'))return;
    const bytes:number[]=[];
    for(let i=1;i<value.length-1;){
      if(value[i]==='\\'){
        const oct=/^[0-3][0-7]{2}/.exec(value.slice(i+1));
        if(oct){bytes.push(parseInt(oct[0],8));i+=4;continue;}
        const ch=value[i+1];if(ch!=='"'&&ch!=='\\')return;bytes.push(ch.charCodeAt(0));i+=2;
      }else{const ch=String.fromCodePoint(value.codePointAt(i)!);bytes.push(...Buffer.from(ch));i+=ch.length;}
    }
    try{value=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(bytes));}catch{return;}
  }
  if(!value.startsWith(prefix))return;
  const path=value.slice(prefix.length);
  if(path&&path.length<=700&&!/[\u0000-\u001f\u007f]/u.test(path))return path;
}

export function diffAnchor(diff:string,index:number):Anchor|undefined {
  const lines=diff.split('\n');
  if(!Number.isSafeInteger(index)||index<0||index>=lines.length)return;
  let oldPath:string|undefined,newPath:string|undefined,oldLine=0,newLine=0,left=0,right=0,inFile=false;
  for(let i=0;i<=index;i++){
    const line=lines[i]!.replace(/\r$/,'');const sign=line[0];
    if(left||right){
      if(line.startsWith('\\ No newline'))continue;
      if(sign==='-'&&left>0){
        if(i===index)return oldPath?{lineIndex:i,path:oldPath,oldLine}:undefined;
        oldLine++;left--;continue;
      }
      if(sign==='+'&&right>0){
        if(i===index)return newPath?{lineIndex:i,path:newPath,newLine}:undefined;
        newLine++;right--;continue;
      }
      if(sign===' '&&left>0&&right>0){oldLine++;newLine++;left--;right--;continue;}
      return;
    }
    if(line.startsWith('diff --git ')){oldPath=undefined;newPath=undefined;inFile=true;continue;}
    if(!inFile)continue;
    if(line.startsWith('--- ')){oldPath=pathName(line.slice(4),'a/');continue;}
    if(line.startsWith('+++ ')){newPath=pathName(line.slice(4),'b/');continue;}
    const h=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(line);
    if(h){oldLine=Number(h[1]);left=Number(h[2]??1);newLine=Number(h[3]);right=Number(h[4]??1);
      if(![oldLine,newLine,left,right].every(Number.isSafeInteger))return;}
  }
}

function comments(events:readonly OrchestratorEvent[],nodeId:string){
  const rows=new Map<string,Comment>();
  let attempt=0,active=false,originCommit:string|undefined;
  for(const event of events){
    if(!('nodeId' in event)||event.nodeId!==nodeId)continue;
    if(event.type==='node.started'){attempt++;active=true;originCommit=undefined;}
    if(active && (event.type==='node.completed'||event.type==='node.failed')){
      originCommit=event.type==='node.completed'?event.publishedCommit:event.verification?.commit;active=false;
    }
    if(event.type==='node.reset'||event.type==='node.interrupted'){active=false;originCommit=undefined;}
    if(event.type!=='node.message')continue;
    const meta=(event as Entry).diffReview;
    if(meta?.kind==='draft')rows.set(meta.comment.id,{...meta.comment,...(!meta.comment.originAttempt&&attempt&&originCommit===meta.comment.commit?{originAttempt:attempt}:{})});
    if(meta?.kind==='review'){const row=rows.get(meta.commentId);if(row)(row.reviews??=[]).push(meta.proof);}
    if(meta?.kind==='handoff')for(const id of meta.ids){const row=rows.get(id);if(row)row.handedOffAt??=event.at;}
  }
  return [...rows.values()];
}

/** Don't forward explicit review handoffs to a reassigned Agent or unsent drafts into dialogue history. */
export function visibleToExecution(event:OrchestratorEvent,run:RunFacts|undefined){
  if(event.type!=='node.message')return true;
  const meta=(event as Entry).diffReview;
  return !meta || meta.kind==='handoff' && run?.nodes[event.nodeId]?.agentId===meta.agentId;
}
function tickets(events: readonly OrchestratorEvent[]) {
  return events.flatMap(event=>{
    if(event.type!=='node.message')return [];
    const mark=(event as Entry).diffReview;
    return mark?.kind==='ticket'?[{event,ticket:mark.ticket}]:[];
  });
}

/** A ticket replaces prior diff handoffs for that dispatch only; unrelated notes stay intact. */
export function executionReviewEvents(events: readonly OrchestratorEvent[], run: RunFacts|undefined) {
  const scheduled=new Map(tickets(events).filter(({event,ticket})=>
    journalAttempts(events,event.nodeId).length+1===ticket.attempt && run?.nodes[event.nodeId]?.agentId===ticket.agentId)
    .map(item=>[item.event.nodeId,item]));
  return events.flatMap<OrchestratorEvent>(event=>{
    if(event.type!=='node.message')return [event];
    const mark=(event as Entry).diffReview, active=scheduled.get(event.nodeId);
    if(mark?.kind==='ticket'){
      if(active?.event!==event)return [];
      const rows=comments(events,event.nodeId), ticket=active.ticket;
      const current=ticket.commentIds.flatMap((id,index)=>{
        const c=rows.find(row=>row.id===id);
        return c && (c.reviews?.at(-1)?.id??null)===ticket.reviewIds[index] ? [c] : [];
      });
      if(!current.length)return [];
      return [{...event,dialogueOnly:false,text:'人工返工单 · 第 '+ticket.attempt+' 轮（原行号属于批注来源版本）：\n'+
        current.map(c=>c.path+' · '+(c.newLine!==undefined?'新行 '+c.newLine:'旧行 '+c.oldLine)+' @ '+c.commit.slice(0,10)+'：'+c.text).join('\n')}];
    }
    if(active&&mark?.kind==='handoff')return [];
    return visibleToExecution(event,run)?[event]:[];
  });
}

export function registerDiffComments(app:FastifyInstance,store:RunStore,
  storage:(id:string)=>Promise<ArtifactStore>,busy:(run:RunFacts,id:string)=>boolean,actor:(headers:Record<string,string|string[]|undefined>)=>string){
  const route='/api/runs/:id/nodes/:nodeId/diff-comments';
  const locks=new Set<string>();
  const current=({id,nodeId}:Params)=>{
    if(!Object.hasOwn(store.snapshot.runs,id))return;
    const run=store.snapshot.runs[id]!;
    if(!Object.hasOwn(run.nodes,nodeId))return;
    return {run,node:run.nodes[nodeId]!};
  };
  const rows=(p:Params)=>comments(store.eventsForRun(p.id),p.nodeId);
  function revision(p:Params){
    const found=current(p);if(!found)return;
    const {run,node}=found;
    if(busy(run,node.id)||!node.agentId||!['implement','review'].includes(node.type))return;
    const agentId=node.dispatch?.agentId??node.agentId;
    if(agentId!==node.agentId)return;
    const commit=node.failureReason?node.verification?.commit:node.finishedAt?node.publishedCommit:undefined;
    if(commit)return {commit,agentId};
  }
  async function capture(p:Params,v:z.infer<typeof version>){
    const first=revision(p);if(!first||first.commit!==v.commit)return;
    const saved=await (await storage(p.id)).loadComparison(p.id,p.nodeId,v.commit);
    const last=revision(p);
    if(!last||last.commit!==first.commit||last.agentId!==first.agentId||!saved||saved.comparison?.baseCommit!==v.baseCommit)return;
    const latest=journalAttempts(store.eventsForRun(p.id),p.nodeId).at(-1);
    return {diff:saved.diff,agentId:first.agentId,attempt:latest?.commit===v.commit ? latest.number : undefined};
  }
  function latestPublished(p:Params){
    const rev=revision(p),attempt=journalAttempts(store.eventsForRun(p.id),p.nodeId).at(-1);
    if(!rev||!attempt||attempt.scope!=='published'||attempt.commit!==rev.commit||attempt.agentId && attempt.agentId!==rev.agentId)return;
    return {commit:rev.commit,attempt:attempt.number,agentId:rev.agentId};
  }
  async function proofTarget(p:Params):Promise<Target|undefined>{
    const latest=latestPublished(p);if(!latest)return;
    const pinned=await (await storage(p.id)).loadAttempt(p.id,p.nodeId,latest.attempt,latest.commit);
    const now=latestPublished(p);
    if(!pinned||now?.attempt!==latest.attempt||now.commit!==latest.commit||now.agentId!==latest.agentId)return;
    return {...latest,baseCommit:pinned.comparison.baseCommit};
  }
  app.get<{Params:Params}>(route,async(req,reply)=>{
    if(!current(req.params))return reply.code(404).send({error:'node_not_found'});
    reply.header('Cache-Control','no-store');
    const target=await proofTarget(req.params)??null;
    return {comments:rows(req.params).map(c=>{
      const last=c.reviews?.at(-1);if(!last)return c;
      const verified=target&&target.attempt===last.attempt&&target.commit===last.commit&&target.baseCommit===last.baseCommit&&target.agentId===c.agentId;
      return {...c,reviewStatus:last.decision==='reopen'?'reopened':verified?'verified':'stale'};
    }),reviewTarget:target,reworkTicket:target ? tickets(store.eventsForRun(req.params.id))
      .find(({event,ticket})=>event.nodeId===req.params.nodeId&&ticket.attempt===target.attempt+1&&ticket.commit===target.commit&&ticket.agentId===target.agentId)?.ticket??null :null};
  });
  app.post<{Params:Params}>(route,async(req,reply)=>{
    const p=req.params,b=draftSchema.safeParse(req.body);
    if(!b.success)return reply.code(400).send({error:'invalid_diff_comment'});
    if(!current(p))return reply.code(404).send({error:'node_not_found'});
    const key=JSON.stringify([p.id,p.nodeId]);if(locks.has(key))return reply.code(409).send(reject('正在保存当前节点的批注，请稍后重试。'));
    locks.add(key);
    try{
      const snap=await capture(p,b.data);
      if(!snap)return reply.code(409).send(reject('差异版本或负责 Agent 已变化、节点正在执行，或缺少已核对的差异。'));
      const anchor=diffAnchor(snap.diff,b.data.lineIndex);
      if(!anchor)return reply.code(400).send({error:'invalid_diff_anchor',message:'请选中差异里实际新增或删除的一行。'});
      if(rows(p).filter(c=>c.commit===b.data.commit).length>=200)return reply.code(409).send(reject('该差异已达到 200 条批注上限。'));
      const at=new Date().toISOString();
      const comment:Comment={...b.data,...anchor,at,id:randomUUID(),agentId:snap.agentId,...(snap.attempt&&{originAttempt:snap.attempt})};
      const event:Entry={type:'node.message',role:'user',dialogueOnly:true,runId:p.id,nodeId:p.nodeId,at,
        text:'已保存行内批注（尚未交接）：'+anchor.path+' · '+b.data.text,diffReview:{kind:'draft',comment}};
      await store.emit(event);return {comment};
    }finally{locks.delete(key);}
  });
  app.post<{Params:Params&{commentId:string}}>(route+'/:commentId/review',async(req,reply)=>{
    const p=req.params,b=proofSchema.safeParse(req.body),reviewer=actor(req.headers).trim();
    if(!b.success||!z.string().uuid().safeParse(p.commentId).success)return reply.code(400).send({error:'invalid_diff_review',message:'请选择验收方式，并写明具体证据（8–800 字符）。'});
    if(!reviewer||reviewer==='anonymous'||reviewer.length>100||/[\u0000-\u001f\u007f]/.test(reviewer))
      return reply.code(400).send({error:'reviewer_required',message:'请先设置可记录的操作人名称。'});
    if(!current(p))return reply.code(404).send({error:'node_not_found'});
    const key=JSON.stringify([p.id,p.nodeId]);if(locks.has(key))return reply.code(409).send(reject('批注正在更新，请重读。'));
    locks.add(key);
    try{
      const c=rows(p).find(item=>item.id===p.commentId);
      if(!c)return reply.code(404).send({error:'comment_not_found'});
      const v=b.data;
      if(!c.handedOffAt||!c.originAttempt||v.attempt<=c.originAttempt||v.commit===c.commit)return reply.code(409).send(reject('需要已交接的原批注和后续轮次的新发布提交。'));
      const orig=await (await storage(p.id)).loadAttempt(p.id,p.nodeId,c.originAttempt,c.commit);
      const anchor=orig&&diffAnchor(orig.diff,c.lineIndex);
      if(!orig||orig.comparison.baseCommit!==c.baseCommit||anchor?.path!==c.path||anchor.oldLine!==c.oldLine||anchor.newLine!==c.newLine)
        return reply.code(409).send(reject('缺少原轮次的可信归档或源代码锚点不一致。'));
      const target=await proofTarget(p);
      if(!target||target.attempt!==v.attempt||target.commit!==v.commit||target.baseCommit!==v.baseCommit||target.agentId!==c.agentId)
        return reply.code(409).send(reject('当前轮次、修复提交或负责 Agent 已变化，请重新核对。'));
      const last=c.reviews?.at(-1);
      if((last?.id??null)!==v.expectedReviewId)return reply.code(409).send(reject('已有新的复验记录，请重读后再决定。'));
      if(v.decision==='reopen'&&last?.decision!=='verify')return reply.code(409).send(reject('尚无已验证结论可重开。'));
      if(v.decision==='verify'&&last?.decision==='verify'&&last.attempt===v.attempt&&last.commit===v.commit)
        return reply.code(409).send(reject('此轮次已验证；如需更正，请先重新打开。'));
      // A new attempt may have started while either archive was read.
      const latest=latestPublished(p);
      if(!latest||latest.attempt!==target.attempt||latest.commit!==target.commit||latest.agentId!==target.agentId)
        return reply.code(409).send(reject('复验期间节点状态发生变化，未记录结论。'));
      const {expectedReviewId,...input}=v;
      const proof:Proof={...input,id:randomUUID(),reviewer,at:new Date().toISOString(),previousId:expectedReviewId};
      const event:Entry={type:'node.message',role:'user',dialogueOnly:true,runId:p.id,nodeId:p.nodeId,at:proof.at,
        text:reviewer+' · '+(v.decision==='verify'?'已人工复验此条修改':'已重开此条问题')+' · 第 '+v.attempt+' 轮 · '+v.commit.slice(0,9),
        diffReview:{kind:'review',commentId:c.id,proof}};
      await store.emit(event);
      return {comment:{...c,reviews:[...(c.reviews??[]),proof],reviewStatus:proof.decision==='verify'?'verified':'reopened'},reviewTarget:target};
    }finally{locks.delete(key);}
  });
  app.post<{Params:Params}>(route+'/rework-ticket',async(req,reply)=>{
    const p=req.params,b=ticketSchema.safeParse(req.body);
    if(!b.success||new Set(b.data.commentIds).size!==b.data.commentIds.length)return reply.code(400).send({error:'invalid_rework_ticket'});
    if(!current(p))return reply.code(404).send({error:'node_not_found'});
    const key=JSON.stringify([p.id,p.nodeId]);
    if(locks.has(key))return reply.code(409).send(reject('正在保存，请稍后重试。'));
    locks.add(key);
    try {
      const v=b.data,target=await proofTarget(p);
      if(!target||target.attempt!==v.attempt||target.baseCommit!==v.baseCommit||target.commit!==v.commit)
        return reply.code(409).send(reject('当前轮次、提交或负责 Agent 已变化，请刷新。'));
      const ids=[...v.commentIds].sort();
      const rowsForNode=rows(p);
      const selected=ids.map(id=>rowsForNode.find(c=>c.id===id));
      if(selected.some(c=>!c||!c.handedOffAt||!c.originAttempt||c.originAttempt>target.attempt||c.agentId!==target.agentId||
        c.reviews?.some(r=>r.decision==='verify'&&r===c.reviews?.at(-1)&&r.attempt===target.attempt&&r.commit===target.commit&&r.baseCommit===target.baseCommit)))
        return reply.code(409).send(reject('有意见已验证、未交回或不属于当前 Agent，未生成返工单。'));
      const reviewIds=selected.map(c=>c!.reviews?.at(-1)?.id??null);
      const latest=latestPublished(p);
      if(!latest||latest.attempt!==target.attempt||latest.commit!==target.commit||latest.agentId!==target.agentId)
        return reply.code(409).send(reject('节点状态已变化，未生成返工单。'));
      const existing=tickets(store.eventsForRun(p.id)).find(({event,ticket})=>event.nodeId===p.nodeId&&ticket.attempt===target.attempt+1)?.ticket;
      if(existing){
        if(existing.agentId===target.agentId&&existing.commit===target.commit&&ids.join()===existing.commentIds.join()&&reviewIds.join()===existing.reviewIds.join())return {ticket:existing};
        return reply.code(409).send(reject('下一轮已有返工单，未重复登记。'));
      }
      const at=new Date().toISOString();
      const ticket:Ticket={id:randomUUID(),agentId:target.agentId,attempt:target.attempt+1,commit:target.commit,commentIds:ids,reviewIds,at};
      const event:Entry={type:'node.message',role:'user',dialogueOnly:true,runId:p.id,nodeId:p.nodeId,at,
        text:'已登记第 '+ticket.attempt+' 轮返工单（'+ids.length+' 条意见），不会自动重跑。',diffReview:{kind:'ticket',ticket}};
      await store.emit(event);
      return {ticket};
    }finally{locks.delete(key);}
  });
  app.post<{Params:Params}>(route+'/handoff',async(req,reply)=>{
    const p=req.params,b=sendSchema.safeParse(req.body);
    if(!b.success||new Set(b.data.commentIds).size!==b.data.commentIds.length)return reply.code(400).send({error:'invalid_diff_handoff'});
    if(!current(p))return reply.code(404).send({error:'node_not_found'});
    const key=JSON.stringify([p.id,p.nodeId]);if(locks.has(key))return reply.code(409).send(reject('当前节点正在处理批注，请稍后重试。'));
    locks.add(key);
    try{
      const snap=await capture(p,b.data);
      if(!snap)return reply.code(409).send(reject('节点正在执行、差异版本或负责 Agent 已变化，未交接。'));
      const selected=rows(p).filter(c=>b.data.commentIds.includes(c.id));
      if(selected.length!==b.data.commentIds.length||selected.some(c=>{
        const anchor=diffAnchor(snap.diff,c.lineIndex);
        return (c.originAttempt!==undefined&&c.originAttempt!==snap.attempt)||c.commit!==b.data.commit||c.baseCommit!==b.data.baseCommit||c.agentId!==snap.agentId||
          !anchor||anchor.path!==c.path||anchor.newLine!==c.newLine||anchor.oldLine!==c.oldLine;
      }))return reply.code(409).send(reject('批注不属于此节点、此版本或原负责 Agent，未交接。'));
      const pending=selected.filter(c=>!c.handedOffAt);
      if(pending.length){
        const at=new Date().toISOString();
        const text='人工差异审阅（'+b.data.baseCommit+' → '+b.data.commit+'），请在下次执行时核对：\n'+
          pending.map(c=>c.path+' · '+(c.newLine!==undefined?'新文件第 '+c.newLine:'旧文件第 '+c.oldLine)+' 行：'+c.text).join('\n');
        const event:Entry={type:'node.message',role:'user',runId:p.id,nodeId:p.nodeId,at,text,
          diffReview:{kind:'handoff',agentId:snap.agentId,ids:pending.map(c=>c.id)}};
        await store.emit(event);for(const c of pending)c.handedOffAt=at;
      }
      return {ok:true,comments:selected};
    }finally{locks.delete(key);}
  });
}
