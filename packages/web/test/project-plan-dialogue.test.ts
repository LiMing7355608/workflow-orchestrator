import { describe,expect,it } from 'vitest';
import { confirmReviewFeedback, projectEditionLink, reviewFeedbackText, withReviewFeedbackText,
 type ComposerDraft, type IterationReceipt, type ReviewBase } from '../src/lib/iteration-review';

const A='cdb9fe65-14da-4dc4-a1cc-53f1c623b244',B='6f4c1053-b496-4d4b-ae46-c99b6b84e29d';
const base:ReviewBase={runId:'run-1',commit:'a'.repeat(40),deliveryRevision:'7c321af1-9679-4a94-9f53-eae5dd4e7cbb',generation:1};
const empty:ComposerDraft={text:'manual',reviewerId:'',receiptId:A,picks:{},feedbackText:'legacy A'};
const attempt={reviewId:A,requestId:'53cbecbe-31b5-42ff-8f4a-43b440a9cc77',expectedPlanRevision:1,expectedPlanSha256:'b'.repeat(64),message:'feedback A'};
const receipt=(id:string,status:'running'|'failed'|'interrupted'|'completed'):IterationReceipt=>({id,baseline:base,status:'completed',createdAt:'',updatedAt:'',
  reviewer:{id:'r',agentId:'opencode',label:'OpenCode',model:'fixture'},suggestions:[],
  dialogue:{sessionId:id,status:'ready',turns:[],requests:[{requestId:attempt.requestId,status,baseRevision:1,baseSha256:attempt.expectedPlanSha256}]}});
describe('shared reader and wizard review scope',()=>{
 it('migrates legacy feedback only to its selected review and preserves manual/team fields',()=>{
  expect(reviewFeedbackText(empty,A)).toBe('legacy A');expect(reviewFeedbackText(empty,B)).toBe('');
  const changed=withReviewFeedbackText(empty,B,'new B');
  expect(reviewFeedbackText(changed,A)).toBe('legacy A');expect(reviewFeedbackText(changed,B)).toBe('new B');expect(changed.text).toBe('manual');
  expect(reviewFeedbackText(withReviewFeedbackText(changed,A,'changed A'),B)).toBe('new B');
 });
 it('never applies a pending request to a distinct review even if a requestId matches',()=>{
  const draft={...empty,feedbackPending:attempt};
  expect(reviewFeedbackText(draft,A)).toBe('feedback A');expect(reviewFeedbackText(draft,B)).toBe('');
  expect(confirmReviewFeedback(draft,receipt(B,'completed'))).toBe(draft);
  const confirmed=confirmReviewFeedback(draft,receipt(A,'completed'));expect(confirmed.feedbackPending).toBeUndefined();expect(reviewFeedbackText(confirmed,A)).toBe('');
 });
 it('retains failed feedback and leaves other review edits unchanged',()=>{
  const draft={...withReviewFeedbackText(empty,B,'B draft'),feedbackPending:attempt};
  const failed=confirmReviewFeedback(draft,receipt(A,'failed'));expect(failed.feedbackPending).toBeUndefined();expect(reviewFeedbackText(failed,A)).toBe(attempt.message);expect(reviewFeedbackText(failed,B)).toBe('B draft');
 });
 it('opens the original meeting record with exact review and generation, never an unrelated title',()=>{
  const route=projectEditionLink('meeting-2',{reviewId:A,baseline:base});
  expect(route).toBe('/documents?meeting=meeting-2&planVersion=2&planReview='+A+'&planChat=1');
  expect(projectEditionLink('../x',{reviewId:A,baseline:base})).toBeUndefined();
  expect(projectEditionLink('meeting-2',{reviewId:'unknown',baseline:base})).toBeUndefined();
  expect(projectEditionLink('meeting-2',{reviewId:A,baseline:{...base,generation:2}})).toContain('planVersion=3');
 });
});
