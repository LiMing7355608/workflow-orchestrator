import { describe, expect, it } from 'vitest';
import { explicitReviewSelectionError, explicitReviewTransport, reviewDepths } from '../src/lib/review-explicit-model';
describe('iteration-specific exact manual model selection',()=>{
 it('never relaxes established native directory routes or the normal editor',()=>{
  for(const x of ['opencode','pi-rpc','codex-review','dsh-review','codebuddy-review','claude-review','http-model',undefined])expect(explicitReviewTransport(x)).toBeUndefined();
  for(const x of ['qwen-review','qoder-review','gemini-review'])expect(explicitReviewTransport(x)).toBe(x);
 });
 it('rejects moving model tiers, missing IDs and unsupported thinking selections',()=>{
  for(const t of ['gemini-review','qwen-review','qoder-review'] as const){
   for(const id of ['', 'auto','DEFAULT','latest','fast','bad model','performance','expert'])expect(explicitReviewSelectionError(t,id)).toBeTruthy();
   const id=t==='gemini-review'?'gemini-2.5-flash':'native/model-v1';
   expect(explicitReviewSelectionError(t,id)).toBeUndefined();
   for(const effort of reviewDepths)expect(Boolean(explicitReviewSelectionError(t,id,effort))).toBe(t!=='qoder-review');
   expect(explicitReviewSelectionError(t,id,'default')).toBeTruthy();
  }
  expect(explicitReviewSelectionError('gemini-review','auto-gemini')).toBeTruthy();
  expect(explicitReviewSelectionError('gemini-review','provider/gemini')).toBeTruthy();
 });
});
