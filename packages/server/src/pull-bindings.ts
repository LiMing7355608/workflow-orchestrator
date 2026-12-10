import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { inspectPullChecks, parsePullUrl } from './github-checks.js';
import { ownedPath, readOptional, writeAtomic } from './project-files.js';

const canonical = (url: string) => parsePullUrl(url)?.url.toLowerCase();
const urlSchema = z.string().max(700).refine(url => Boolean(canonical(url))).transform(url => canonical(url)!);
const head = z.string().regex(/^[a-f0-9]{40}$/i).transform(s => s.toLowerCase());
const lookupSchema = z.object({url:urlSchema}).strict();
const input = lookupSchema.extend({runId:z.string().min(1).max(200),nodeId:z.string().min(1).max(200),headSha:head}).strict();
const entry = input.extend({savedAt:z.string().datetime()});
const data = z.object({version:z.literal(1),bindings:z.array(entry).max(500)});
export const guardSchema = lookupSchema.extend({headSha:head,signal:z.enum(['ci','review','conflict'])}).strict();
export const handoffSchema=guardSchema.extend({runId:input.shape.runId,nodeId:input.shape.nodeId}).strict();
export type PullBinding = z.output<typeof entry>;
export type PullGuard = z.output<typeof guardSchema>;

export class PullBindings {
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private readonly root:string) {}
  private path(){return ownedPath(this.root,'github-pull-bindings.json');}
  private async read() {
    const raw = await readOptional(await this.path());
    return raw === undefined ? [] : data.parse(JSON.parse(raw)).bindings;
  }
  async lookup(url:string){return (await this.read()).find(row=>row.url===canonical(url))??null;}
  async list(){return (await this.read()).sort((a,b)=>b.savedAt.localeCompare(a.savedAt)||a.url.localeCompare(b.url)).slice(0,100);}
  private mutate(fn:(rows:PullBinding[])=>PullBinding[]){
    const result=this.pending.then(async()=>{
      const bindings=fn(await this.read());
      if(bindings.length>500)throw new Error('binding_limit');
      await writeAtomic(await this.path(),JSON.stringify({version:1,bindings})+'\n',0o600);
    });
    this.pending=result.catch(()=>{});return result;
  }
  async save(value:z.output<typeof input>){
    const binding={...value,savedAt:new Date().toISOString()};
    await this.mutate(rows=>[binding,...rows.filter(r=>r.url!==binding.url)]);
    return binding;
  }
  async remove(url:string){await this.mutate(rows=>rows.filter(r=>r.url!==canonical(url)));}
}

export function registerPullBindings(app:FastifyInstance,bindings:PullBindings,
  target:(runId:string,nodeId:string)=>'run_not_found'|'node_not_found'|'ineligible_target'|null){
  app.get('/api/github/pull-bindings',async()=>({bindings:await bindings.list()}));
  app.post('/api/github/pull-bindings/lookup',async(req,reply)=>{
    const parsed=lookupSchema.safeParse(req.body);
    if(!parsed.success)return reply.code(400).send({error:'invalid_pull_url'});
    return {binding:await bindings.lookup(parsed.data.url)};
  });
  app.post('/api/github/pull-bindings',async(req,reply)=>{
    const parsed=input.safeParse(req.body);
    if(!parsed.success)return reply.code(400).send({error:'invalid_pull_binding'});
    const error=target(parsed.data.runId,parsed.data.nodeId);
    if(error)return reply.code(error==='ineligible_target'?400:404).send({error,message:error==='ineligible_target'?'请选择实现或审查节点。':undefined});
    try{return {binding:await bindings.save(parsed.data)};}catch(e){
      if(e instanceof Error && e.message==='binding_limit')return reply.code(409).send({error:'binding_limit',message:'本机最多保存 500 条责任关联，请先移除旧关联。'});
      throw e;
    }
  });
  app.delete('/api/github/pull-bindings',async(req,reply)=>{
    const parsed=lookupSchema.safeParse(req.body);
    if(!parsed.success)return reply.code(400).send({error:'invalid_pull_url'});
    await bindings.remove(parsed.data.url);return {binding:null};
  });
}

export const signalLabel={ci:'CI 检查失败',review:'审查要求修改',conflict:'合并冲突'} as const;
export async function checkPullGuard(bindings:PullBindings,guard:PullGuard,runId:string,nodeId:string,request?:typeof fetch){
  const matches=(b:PullBinding|null)=>Boolean(b && b.runId===runId && b.nodeId===nodeId && b.headSha===guard.headSha);
  const stale='责任节点或 PR 版本已变化，请刷新并重新确认关联。';
  const before=await bindings.lookup(guard.url);
  if(!matches(before))return {ok:false,message:stale} as const;
  const pr=parsePullUrl(guard.url)!;
  try{
    const now=await inspectPullChecks(pr,request);
    if(now.headSha.toLowerCase()!==guard.headSha || now.state!=='open')
      return {ok:false,message:'PR 已关闭、合并或切换版本，未回派。'} as const;
    const valid=guard.signal==='ci' ? !now.partial && now.checks.some(c=>c.state==='failed') :
      guard.signal==='review' ? (now.reviewChanges??0)>0 : now.mergeability==='conflict';
    if(!valid)return {ok:false,message:'该问题已消失或 GitHub 尚不能确认，未回派。'} as const;
  }catch{return {ok:false,message:'无法重新核验 GitHub 状态，未回派。'} as const;}
  const after=await bindings.lookup(guard.url);
  if(!matches(after)||before!.savedAt!==after!.savedAt)return {ok:false,message:stale} as const;
  return {ok:true,message:'操作人已确认回派：'+pr.url+'（提交 '+guard.headSha+'）报告'+signalLabel[guard.signal]+'。请核对本地改动，修复并重新验证该节点的交付。'} as const;
}
