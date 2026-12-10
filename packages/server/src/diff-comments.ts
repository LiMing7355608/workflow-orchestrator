import {randomUUID} from 'node:crypto';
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
type Comment=Anchor&{id:string;agentId:string;baseCommit:string;commit:string;at:string;text:string;handedOffAt?:string};
type Mark={kind:'draft';comment:Comment}|{kind:'handoff';agentId:string;ids:string[]};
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
  for(const event of events){
    if(event.type!=='node.message'||event.nodeId!==nodeId)continue;
    const meta=(event as Entry).diffReview;
    if(meta?.kind==='draft')rows.set(meta.comment.id,{...meta.comment});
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
export function registerDiffComments(app:FastifyInstance,store:RunStore,
  storage:(id:string)=>Promise<ArtifactStore>,busy:(run:RunFacts,id:string)=>boolean){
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
    return {diff:saved.diff,agentId:first.agentId};
  }
  app.get<{Params:Params}>(route,async(req,reply)=>current(req.params)?{comments:rows(req.params)}:reply.code(404).send({error:'node_not_found'}));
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
      const comment:Comment={...b.data,...anchor,at,id:randomUUID(),agentId:snap.agentId};
      const event:Entry={type:'node.message',role:'user',dialogueOnly:true,runId:p.id,nodeId:p.nodeId,at,
        text:'已保存行内批注（尚未交接）：'+anchor.path+' · '+b.data.text,diffReview:{kind:'draft',comment}};
      await store.emit(event);return {comment};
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
        return c.commit!==b.data.commit||c.baseCommit!==b.data.baseCommit||c.agentId!==snap.agentId||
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
