import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {readOptional,writeAtomic} from './project-files.js';

const phases=['accepted','running','succeeded','failed','unknown'] as const;
const row=z.object({requestId:z.string().uuid(),runId:z.string(),nodeId:z.string(),fingerprint:z.string(),owner:z.string().uuid(),
  operation:z.literal('reset').optional(),invalidatedNodes:z.number().int().nonnegative().optional(),
  state:z.enum(phases),createdAt:z.string(),updatedAt:z.string(),message:z.string(),signal:z.enum(['ci','review','conflict']).optional()});
const ledger=z.object({version:z.literal(1),rows:z.array(row).max(2000)});
function inconsistent(){
  return Object.assign(new Error('操作回执记录不完整或归属不符，请先核对节点事件和产物。'),
    {statusCode:409,code:'inconsistent_retry_receipts'});
}
type Row=z.infer<typeof row>;
type Binding=Pick<Row,'nodeId'|'operation'|'fingerprint'>;
function assertBinding(r:Row,expected:Binding){
  if(r.fingerprint!==expected.fingerprint||r.nodeId!==expected.nodeId||r.operation!==expected.operation)throw inconsistent();
}
type Public=Omit<Row,'owner'|'fingerprint'>;
export type Result={state:'succeeded'|'failed'|'unknown';message:string;invalidatedNodes?:number};
type Payload={nodeId:string;previewToken:string;operation?:'reset';reason?:string;allowUnverified?:boolean};
type Params={id:string;nodeId:string};
// Compare UUIDs by value while preserving original spelling on disk and in responses.
const requestKey=(value:string)=>value.toLowerCase();
export class RetryReceipts{
  private readonly owner=randomUUID();
  private readonly queues=new Map<string,Promise<unknown>>();
  constructor(private readonly file:(runId:string)=>Promise<string>){}
  private serial<T>(id:string,fn:()=>Promise<T>):Promise<T>{
    const job=(this.queues.get(id)??Promise.resolve()).catch(()=>{}).then(fn);
    this.queues.set(id,job);
    void job.finally(()=>{if(this.queues.get(id)===job)this.queues.delete(id);}).catch(()=>{});
    return job;
  }
  private async rows(id:string){
    const raw=await readOptional(await this.file(id));
    if(raw===undefined)return [];
    let value:unknown;
    try{value=JSON.parse(raw);}catch{throw inconsistent();}
    const parsed=ledger.safeParse(value);
    if(!parsed.success)throw inconsistent();
    const {rows}=parsed.data;
    const seen=new Set<string>();
    for(const entry of rows){
      const key=requestKey(entry.requestId);
      if(entry.runId!==id||seen.has(key)){
        throw inconsistent();
      }
      seen.add(key);
    }
    return rows;
  }
  private async persist(id:string,rows:Row[]){await writeAtomic(await this.file(id),JSON.stringify({version:1,rows})+'\n',0o600);}
  private visible(r:Row):Public{
    const {owner,fingerprint:_,...value}=r;
    return (value.state==='accepted'||value.state==='running')&&owner!==this.owner?
      {...value,state:'unknown',message:'服务曾中断，无法证明本次执行结果。请核对节点事件和产物；不会自动重跑。'}:value;
  }
  async list(id:string,nodeId:string){return (await this.rows(id)).filter(r=>r.nodeId===nodeId).reverse().slice(0,20).map(r=>this.visible(r));}
  async get(id:string,nodeId:string,requestId:string){const r=(await this.rows(id)).find(r=>requestKey(r.requestId)===requestKey(requestId)&&r.nodeId===nodeId);return r?this.visible(r):null;}
  private async mark(id:string,rid:string,binding:Binding,state:Row['state'],message:string,invalidatedNodes?:number){
    return this.serial(id,async()=>{
      const rows=await this.rows(id),r=rows.find(v=>requestKey(v.requestId)===requestKey(rid));
      if(!r||r.owner!==this.owner)throw Error('retry_receipt_lost');
      assertBinding(r,binding);
      if(invalidatedNodes!==undefined)r.invalidatedNodes=invalidatedNodes;
      r.state=state;r.message=message;r.updatedAt=new Date().toISOString();await this.persist(id,rows);return this.visible(r);
    });
  }
  async execute(id:string,requestId:string,action:Payload,work:()=>Promise<Result>){
    // Keep the local-action fingerprint stable so pre-existing local receipts still deduplicate.
    const scope=action.operation==='reset'?['reset',action.reason]:null;
    // Keep the ordinary confirmation fingerprint identical to older ledgers; an
    // unverified override is a distinct human decision and must not deduplicate
    // against a normal retry of the same preview.
    const fingerprint=createHash('sha256').update(JSON.stringify(action.allowUnverified === true
      ?[id,action.nodeId,action.previewToken,scope,'unverified']
      :[id,action.nodeId,action.previewToken,scope])).digest('hex');
    const binding={nodeId:action.nodeId,operation:action.operation,fingerprint};
    const reserved=await this.serial(id,async()=>{
      const rows=await this.rows(id),found=rows.find(r=>requestKey(r.requestId)===requestKey(requestId));
      if(found){
        if(found.fingerprint!==fingerprint)return {kind:'conflict'} as const;
        // Matching inputs cannot legitimately describe a different operation or node.
        assertBinding(found,binding);
        return {kind:'existing',receipt:this.visible(found)} as const;
      }
      if(rows.length>=2000)return {kind:'limit'} as const;
      const at=new Date().toISOString();
      const next:Row={requestId,runId:id,nodeId:action.nodeId,state:'accepted',operation:action.operation,
        message:action.operation==='reset'?'已登记重置确认，正在核对影响范围。':'已保存人工确认，尚未确认节点开始执行。',
        owner:this.owner,fingerprint,createdAt:at,updatedAt:at};
      await this.persist(id,[...rows,next]);return {kind:'new'} as const;
    });
    if(reserved.kind!=='new')return reserved;
    // The running record must reach durable storage before the worker may execute any effect.
    await this.mark(id,requestId,binding,'running','正在核验并处理这次确认。');
    let outcome:Result;
    try{outcome=await work();}catch{outcome={state:'unknown',message:'无法确认本次操作的最终结果，请检查节点历史；不会自动重试。'};}
    const receipt=await this.mark(id,requestId,binding,outcome.state,outcome.message,outcome.invalidatedNodes);
    return {kind:'done',receipt} as const;
  }
}

export function registerRetryReceipts(app:FastifyInstance,db:RetryReceipts,has:(p:Params)=>boolean){
  const route='/api/runs/:id/nodes/:nodeId/retry-receipts';
  app.get<{Params:Params}>(route,async(req,reply)=>{
    if(!has(req.params))return reply.code(404).send({error:'node_not_found'});
    reply.header('Cache-Control','no-store');return {receipts:await db.list(req.params.id,req.params.nodeId)};
  });
  app.get<{Params:Params&{requestId:string}}>(route+'/:requestId',async(req,reply)=>{
    if(!has(req.params))return reply.code(404).send({error:'node_not_found'});
    if(!z.string().uuid().safeParse(req.params.requestId).success)return reply.code(400).send({error:'invalid_request_id'});
    const receipt=await db.get(req.params.id,req.params.nodeId,req.params.requestId);
    if(!receipt)return reply.code(404).send({error:'receipt_not_found'});
    reply.header('Cache-Control','no-store');return {receipt};
  });
}
