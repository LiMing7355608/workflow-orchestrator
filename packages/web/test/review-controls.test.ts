import { describe,expect,it } from 'vitest';
import { activeReviewCall, hasPendingReviewWork, planSelection, reviewControlAcknowledged,
 type IterationReceipt, type ReviewQueueItem, type ReviewControlIntent } from '../src/lib/iteration-review';
const id='184cc024-9d3e-409e-892e-db3af5a695a1',req='ac397af5-d040-46ab-9c5a-9c00d117682f';
const plan={revision:2,sha256:'a'.repeat(64),title:'V2',summary:'plan',sections:[],updatedAt:'',artifactReady:true};
const row=(status:ReviewQueueItem['status']):ReviewQueueItem=>({requestId:req,message:'UI focus',status,createdAt:'',updatedAt:''});
const receipt:IterationReceipt={id,status:'completed',createdAt:'',updatedAt:'',
  baseline:{runId:'run-fixture',commit:'a'.repeat(40),deliveryRevision:'rev',generation:1},
  reviewer:{id:'r',agentId:'codex',model:'fixture',label:'Codex'},suggestions:[],plan,
  dialogue:{sessionId:id,status:'ready',turns:[],requests:[]}};
describe('review feedback control bindings',()=>{
 it('blocks adopting a paused queue as well as running initial and dialogue',()=>{
  const pick={reviewId:id,planRevision:2,planSha256:plan.sha256};
  expect(planSelection(receipt,pick,[])).toBeTruthy();
  expect(planSelection({...receipt,queuePaused:true,feedbackQueue:[row('queued')]},pick,[])).toBeUndefined();
  expect(hasPendingReviewWork({...receipt,status:'running'})).toBe(true);
  expect(hasPendingReviewWork({...receipt,feedbackQueue:[row('running')]})).toBe(true);
  expect(planSelection({...receipt,feedbackQueue:[row('completed')]},pick,[])).toBeTruthy();
 });
 it('terminates only an active request bound by server, never guesses from model label or review id',()=>{
   expect(activeReviewCall({...receipt,status:'running'})).toBeUndefined();
   expect(activeReviewCall({...receipt,activeRequestId:req})).toBe(req);
 });
 it('reconciles only matching queue, retry and restart request ids',()=>{
  const attempt:ReviewControlIntent={kind:'queue',requestId:req,message:'UI focus'};
  expect(reviewControlAcknowledged({...receipt,feedbackQueue:[row('queued')]},attempt)).toBe(true);
  expect(reviewControlAcknowledged({...receipt,feedbackQueue:[{...row('queued'),requestId:id}]},attempt)).toBe(false);
  expect(reviewControlAcknowledged({...receipt,restartRequests:[{requestId:req,status:'running'}]},{kind:'restart',requestId:req})).toBe(true);
  expect(reviewControlAcknowledged({...receipt,restartRequests:[{requestId:id,status:'running'}]},{kind:'restart',requestId:req})).toBe(false);
 });
 it('cancel and remove acknowledge only their own actual state',()=>{
  expect(reviewControlAcknowledged({...receipt,feedbackQueue:[row('completed')]},{kind:'cancel',requestId:req})).toBe(false);
  expect(reviewControlAcknowledged({...receipt,feedbackQueue:[row('cancelled')]},{kind:'cancel',requestId:req})).toBe(true);
  expect(reviewControlAcknowledged(receipt,{kind:'remove'})).toBe(false);
  expect(reviewControlAcknowledged(undefined,{kind:'remove'})).toBe(true);
 });
 it('pause only represents the queue and resume is a separately acknowledged action',()=>{
  expect(reviewControlAcknowledged({...receipt,activeRequestId:req,queuePaused:true},{kind:'pause'})).toBe(true);
  expect(reviewControlAcknowledged({...receipt,queuePaused:true},{kind:'resume'})).toBe(false);
  expect(reviewControlAcknowledged({...receipt,queuePaused:false},{kind:'resume'})).toBe(true);
 });
});
