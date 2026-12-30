import type { FastifyInstance } from 'fastify';
import { isWorkspaceFilePath, nodeControlVersion } from '@orchestrator/core';
import { z } from 'zod';
import { localWorkbench, readablePublishedSelection } from './published-files.js';
import { checkPublishedRef, fileKind, imageType, publishedBlobs, readPublishedBlob, SnapshotChanged } from './published-snapshot.js';
import type { RunStore } from './store.js';

const limit = 4 * 1024 * 1024;
const pin = z.object({
  expectedCommit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/),
  expectedRevision: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,127}$/i),
});
export const visualChoiceInput = pin.extend({ path: z.string().max(512).refine(isWorkspaceFilePath) }).strict();
type Input = z.infer<typeof visualChoiceInput>;
class VisualUnavailable extends Error {}
const messageStale = '交付版本已变化或不可用，请重新打开对应节点。';
const messageUnavailable = '图片不在本版交付清单内、格式不符或超过预览限制。';

export function visualKind(path: string): 'capture' | 'concept' | 'demo' | 'asset' {
  const parts = path.toLowerCase().split('/').slice(0, -1);
  // Only explicit authoring buckets declare provenance; never promote an ordinary image to a test result.
  if (parts.some(s => ['concepts','mockups'].includes(s))) return 'concept';
  if (parts.some(s => ['demos','storyboards'].includes(s))) return 'demo';
  if (parts.some(s => ['screenshots','captures'].includes(s))) return 'capture';
  return 'asset';
}
const labels = { capture: '运行截图（提交方标注）', concept: '概念效果图', demo: '演示图', asset: '交付图片（未标注来源）' };
function allowed(path: string, bytes: number) {
  return isWorkspaceFilePath(path) && !/[\u202a-\u202e\u2066-\u2069]/u.test(path) && /\.(?:png|jpe?g|webp)$/i.test(path) && fileKind(path,0) === 'image'
    && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= limit;
}
// Bound the decoded surface as well as compressed bytes. Never decode untrusted inputs on the server.
export function visualDimensions(bytes: Buffer, mime: string): [number, number] {
  let w = 0, h = 0;
  if (mime === 'image/png' && bytes.length >= 33 && bytes.readUInt32BE(8) === 13 && bytes.toString('ascii',12,16) === 'IHDR') {
    let pos=8,idat=false,ended=false;
    while(pos+12<=bytes.length){
      const n=bytes.readUInt32BE(pos),tag=bytes.toString('ascii',pos+4,pos+8);
      if(n>bytes.length-pos-12 || tag==='acTL')throw new VisualUnavailable();
      if(tag==='IDAT' && n>0)idat=true;
      pos+=12+n;
      if(tag==='IEND'){ended=n===0 && pos===bytes.length;break;}
    }
    if(!idat||!ended)throw new VisualUnavailable();
    w = bytes.readUInt32BE(16); h = bytes.readUInt32BE(20);
  } else if (mime === 'image/webp' && bytes.length >= 26 && bytes.readUInt32LE(4) + 8 === bytes.length) {
    let pos=12,pixels=false,canvasW=0,canvasH=0;
    while(pos+8<=bytes.length){
      const chunk=bytes.toString('ascii',pos,pos+4),n=bytes.readUInt32LE(pos+4),pad=n%2;
      if(n>bytes.length-pos-8-pad || chunk==='ANIM' || chunk==='ANMF')throw new VisualUnavailable();
      const start=pos+8;
      if(chunk==='VP8X'){
        if(pos!==12 || n!==10 || (bytes[start]! & 2))throw new VisualUnavailable();
        canvasW=bytes.readUIntLE(start+4,3)+1;canvasH=bytes.readUIntLE(start+7,3)+1;
      }
      if(chunk==='VP8 '||chunk==='VP8L'){
        if(pixels || (!canvasW && pos!==12)) throw new VisualUnavailable();
        if(chunk==='VP8L'){
          if(n<5 || bytes[start]!==0x2f)throw new VisualUnavailable();
          const info=bytes.readUInt32LE(start+1);
          if((info>>>29)!==0)throw new VisualUnavailable();
          w=(info&16383)+1;h=((info>>>14)&16383)+1;
        }else{
          if(n<10 || (bytes[start]!&1)!==0 || !bytes.subarray(start+3,start+6).equals(Buffer.from([0x9d,1,0x2a])))throw new VisualUnavailable();
          w=bytes.readUInt16LE(start+6)&16383;h=bytes.readUInt16LE(start+8)&16383;
        }
        pixels=true;
      }
      pos+=8+n+pad;
    }
    if(!pixels || pos!==bytes.length || (canvasW && (w!==canvasW || h!==canvasH)))throw new VisualUnavailable();
  } else if (mime === 'image/jpeg') {
    if(bytes.length<8 || bytes.readUInt16BE(bytes.length-2)!==0xffd9 || bytes.indexOf(Buffer.from([0xff,0xda]),2)<0)throw new VisualUnavailable();
    let i=2;
    while (i+4 <= bytes.length && bytes[i] === 255) {
      while (i<bytes.length && bytes[i] === 255) i++;
      const marker=bytes[i++]; if (marker===undefined || marker===0xda || marker===0xd9 || i+2>bytes.length) break;
      const len=bytes.readUInt16BE(i); if (len<2 || i+len>bytes.length) break;
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker) && len>=8) {
        h=bytes.readUInt16BE(i+3); w=bytes.readUInt16BE(i+5); break;
      }
      i+=len;
    }
  }
  if (!w || !h || Math.max(w,h)>8192 || w*h>16_777_216) throw new VisualUnavailable();
  return [w,h];
}

async function visuals(store: RunStore, id: string, nodeId: string, q: z.infer<typeof pin>, path?: string) {
  const current = () => readablePublishedSelection(store,id,nodeId,q.expectedCommit,q.expectedRevision);
  const selection=await current();
  if (!selection) throw new SnapshotChanged(messageStale);
  const { root,files }=selection;
  const eligible=files.filter(f=>allowed(f.path,f.bytes) && (path===undefined || f.path===path));
  if (path!==undefined && !eligible.length) throw new VisualUnavailable();
  const blobs=await publishedBlobs(root,id,nodeId,q.expectedCommit,eligible.map(f=>f.path));
  const images=eligible.flatMap(f=>{
    const blob=blobs.get(f.path);
    if (!blob || blob.size!==f.bytes) return [];
    return [{ path:f.path,bytes:f.bytes,kind:visualKind(f.path),blob:blob.hash }];
  });
  const verify = async () => {
    await checkPublishedRef(root,id,nodeId,q.expectedCommit);
    if ((await current())?.fingerprint !== selection.fingerprint) throw new SnapshotChanged(messageStale);
  };
  return { images,root,verify,conditionalGraphVersion:'conditionalGraphVersion' in selection?selection.conditionalGraphVersion:undefined,excluded:files.filter(f=>/\.(png|jpe?g|webp|gif|avif|svg)$/i.test(f.path)).length-images.length };
}

export async function readVisualEvidence(store: RunStore,id: string,nodeId: string,q: Input) {
  const { images,root,verify }=await visuals(store,id,nodeId,q,q.path);
  const item=images[0]; if (!item) throw new VisualUnavailable();
  const data=await readPublishedBlob(root,{hash:item.blob,size:item.bytes},limit);
  const mime=imageType(item.path,data);
  visualDimensions(data,mime);
  await verify();
  return {item,data,mime};
}

export function visualFeedbackText(item: {path:string;kind:keyof typeof labels}, input: Input, text: string, closed: boolean) {
  return (closed ? '新修订提议（不修改已签收版本）' : '视觉偏好（不是签收或验收结论）') + '：' + labels[item.kind]
    + '\n文件：' + item.path + '\n交付版本：' + input.expectedRevision + ' · ' + input.expectedCommit + '\n用户意见：' + text;
}
export function visualError(error: unknown) {
  return error instanceof SnapshotChanged ? {status:409,message:messageStale} : {status:422,message:messageUnavailable};
}
export function registerVisualEvidence(app: FastifyInstance,store: RunStore) {
  for (const read of [false,true]) app.get<{Params:{id:string;nodeId:string}}>(
    '/api/runs/:id/nodes/:nodeId/visual-review' + (read ? '/image' : ''), async (req,reply) => {
      reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff')
        .header('Cross-Origin-Resource-Policy','same-origin').header('Content-Security-Policy',"default-src 'none'; sandbox");
      if (!localWorkbench(req)) return reply.code(403).send({message:'请在本机工作台查看。'});
      const {id,nodeId}=req.params;
      try {
        if (read) {
          const q=visualChoiceInput.safeParse(req.query); if(!q.success) return reply.code(400).send({message:'图片版本或路径不正确。'});
          const {data,mime}=await readVisualEvidence(store,id,nodeId,q.data);
          return reply.type(mime).send(data);
        }
        const q=pin.strict().safeParse(req.query); if(!q.success) return reply.code(400).send({message:'请选择明确的交付版本。'});
        const {images,verify,excluded,conditionalGraphVersion}=await visuals(store,id,nodeId,q.data);
        await verify();
        return {runId:id,nodeId,graphVersion:conditionalGraphVersion??nodeControlVersion(store.snapshot.runs[id]!),...(conditionalGraphVersion!==undefined&&{closed:true,paused:true}),commit:q.data.expectedCommit,revision:q.data.expectedRevision,images,excluded};
      } catch(error) { const e=visualError(error);return reply.code(e.status).send({message:e.message}); }
    });
}
