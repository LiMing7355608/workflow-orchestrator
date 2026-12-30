import {z} from 'zod';
import {archiveSafePath} from './project-zip.js';

/* These schemas contain only reviewed public deliverables, not provider raw
 * logs, private reasoning, or unrecognized properties. */
export const replySectionIds=['purpose','baseline','scope','users-roles','frontend','backend','data-interfaces','security-offline',
  'milestones','risks','deliverables-acceptance','changes-invariants'] as const;
const text=(n:number,min=1)=>z.string().trim().min(min).max(n);
export const publicReplySensitive=/(?:private key|api.?key|secret.?key|access.?token|refresh.?token|password|authorization|credential|client.?secret|token|passwd|secret)\s*["']?\s*[:=]\s*["']?[^,\s"'{}]{4,}|(?:Bearer\s+[A-Za-z0-9._~-]{8,}|(?:sk-|ghp_|github_pat_|AKIA|glpat-|xox[baprs]-|hf_)[A-Za-z0-9_-]{12,}|-----BEGIN .*PRIVATE KEY-----)|(?:https?:\/\/[^/\s:@]+:[^/\s@]+@)|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/i;
const safe=(n:number,min=1)=>text(n,min).refine(v=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)&&
  !/<\/?[a-z][^>]*>|!\[|javascript\s*:/i.test(v)&&!publicReplySensitive.test(v));
const evidence=z.object({path:text(240).refine(archiveSafePath),line:z.number().int().positive().max(2_000_000),quote:text(220)}).strict();
export const replySuggestionFields={title:text(100),priority:z.enum(['P0','P1','P2']),category:text(45),problem:text(650),
  acceptance:text(650),rationale:text(550)};
export const replySuggestionInput=z.object({...replySuggestionFields,evidence:z.array(evidence).max(3)}).strict();
export const replySuggestionsSchema=z.object({suggestions:z.array(replySuggestionInput).max(8)}).strict();
export const safePartialSection=z.object({id:z.enum(replySectionIds),title:safe(100),body:safe(2000,20)}).strict();
export const safePartialSuggestion=z.object({title:safe(100),priority:z.enum(['P0','P1','P2']),category:safe(45),problem:safe(650),
  acceptance:safe(650),rationale:safe(550),evidence:z.array(z.object({path:text(240).refine(archiveSafePath),line:z.number().int().positive().max(2_000_000),quote:safe(220)}).strict()).max(3)}).strict();
export const incompleteIterationReplySchema=z.object({
  reason:z.enum(['invalid_json','ambiguous_json','missing_fields','invalid_fields','too_large']),
  rawSha256:z.string().regex(/^[a-f0-9]{64}$/),rawBytes:z.number().int().nonnegative(),
  issues:z.array(z.string().min(1).max(120)).max(32),
  missingSections:z.array(z.enum(replySectionIds)).max(12),
  partial:z.object({
    assistantMessage:safe(2000).optional(),
    plan:z.object({title:safe(160).optional(),summary:safe(1200,20).optional(),
      sections:z.array(safePartialSection).max(12)}).strict().optional(),
    suggestions:z.array(safePartialSuggestion).max(8).optional()
  }).strict().refine(x=>Buffer.byteLength(JSON.stringify(x),'utf8')<=60_000)
}).strict();
export type IncompleteIterationReply=z.infer<typeof incompleteIterationReplySchema>;
export const safePartialTitle=safe(160),safePartialSummary=safe(1200,20),safePartialAssistant=safe(2000);

/** Provider schema deliberately uses the widely supported structured-output
 * subset. Local validation remains authoritative for lengths, 12 unique IDs,
 * evidence and data boundaries. The native client receives no extra tools. */
const string={type:'string'};
const obj=(properties:Record<string,unknown>)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const arr=(items:unknown)=>({type:'array',items});
export function iterationReplyJsonSchema(full:boolean){
 const suggestion=obj({title:string,priority:{type:'string',enum:['P0','P1','P2']},category:string,problem:string,
   evidence:arr(obj({path:string,line:{type:'integer'},quote:string})),acceptance:string,rationale:string});
 if(!full)return obj({suggestions:arr(suggestion)});
 return obj({assistantMessage:string,suggestions:arr(suggestion),plan:obj({title:string,summary:string,
   sections:arr(obj({id:{type:'string',enum:[...replySectionIds]},title:string,body:string}))})});
}
