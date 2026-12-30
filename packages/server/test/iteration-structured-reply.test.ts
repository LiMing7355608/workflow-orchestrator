import {describe,it,expect} from 'vitest';
import {decodeIterationFullReply,IncompleteIterationReplyError,completionSupplement,prepareIterationReviewPrompt,iterationReplyJsonSchema} from '../src/iteration-review-reply.js';
import {iterationReviewScope,type IterationBaseline} from '../src/iteration-review.js';
import {frozenIterationSource,PLAN_SECTIONS} from '../src/iteration-plan.js';
const full=()=>({assistantMessage:'公开答复：保留已经签收的原版验收边界。',suggestions:[{title:'验证访问权限',priority:'P1',category:'数据',problem:'待核查访问条件',evidence:[{path:'backend/app.py',line:2,quote:'return 4'}],acceptance:'逐条复测边界',rationale:'只依据签收快照片段'}],plan:{title:'智慧图书馆 V2 计划',summary:'核对已签收版本、保留现有功能和验收门禁，按实际证据规划后续优化工作。',sections:PLAN_SECTIONS.map(id=>({id,title:id,body:'待优化事项：保留原始验收条件，以真实数据进行回归并按人类决定完成整改。'}))}});
function failure(raw:string){try{decodeIterationFullReply(raw,e=>e.path==='backend/app.py'&&e.line===2&&e.quote==='return 4');throw Error('unexpected success');}catch(e){expect(e).toBeInstanceOf(IncompleteIterationReplyError);return (e as IncompleteIterationReplyError).incomplete;}}
describe('actual public review reply contract, never synthetic success',()=>{
 it('accepts single JSON, fence, and harmless surrounding public prose with exact source text',()=>{
  const obj=full(),text=JSON.stringify(obj);
  for(const raw of [text,'\ufeff'+text,'\x60\x60\x60json\n'+text+'\n\x60\x60\x60','本轮项目优化计划如下：\n\x60\x60\x60json\n'+text+'\n\x60\x60\x60\n请用户确认。','以下为结果\n'+text+'\n结束'])
   expect(decodeIterationFullReply(raw)).toEqual(obj);
 });
 it('retains actual complete fields when last JSON value was cut off',()=>{
  const obj=full(),text=JSON.stringify(obj),cut=text.indexOf('"changes-invariants"');
  const err=failure(text.slice(0,cut+13));
  expect(err.reason).toBe('invalid_json');expect(err.partial.assistantMessage).toBe(obj.assistantMessage);
  expect(err.partial.plan?.sections).toHaveLength(11);expect(err.missingSections).toEqual(['changes-invariants']);
  expect(err.partial.suggestions?.[0]?.evidence).toEqual(obj.suggestions[0]?.evidence);
  expect(completionSupplement(err)).toContain('changes-invariants');expect(completionSupplement(err)).toContain('用户已明确要求');
 });
 it('reports missing assistant and exact omitted section, never invents missing text',()=>{
  const {assistantMessage:_,...obj}=full();obj.plan.sections.pop();
  const err=failure(JSON.stringify(obj));expect(err.reason).toBe('missing_fields');expect(err.issues.join(' ')).toContain('assistantMessage');
  expect(err.missingSections).toEqual(['changes-invariants']);expect(err.partial.assistantMessage).toBeUndefined();
  expect(err.partial.plan?.sections).toHaveLength(11);
 });
 it('rejects conflicting multiple payloads or duplicate keys with no fabricated partial',()=>{
  const a=full(),b=full();b.plan.title='冲突第二份';
  const err=failure(JSON.stringify(a)+'\n'+JSON.stringify(b));expect(err.reason).toBe('ambiguous_json');expect(err.partial).toEqual({});
  expect(failure('{"assistantMessage":"另一个",'+JSON.stringify(a).slice(1)).reason).toBe('ambiguous_json');
  expect(failure(JSON.stringify(a).replace('"plan":{','"plan":{"title":"重复章",')).reason).toBe('ambiguous_json');
 });
 it('accepts harmless extra fields only by explicit allowlist and an array of real body strings',()=>{
  const a=full();const expected=a.plan.sections[0]!.body;const b=JSON.parse(JSON.stringify(a));
  b.plan.sections[0].body=[expected,'第二项明确保留验收要求'];b.hiddenPermission='DO NOT USE';b.plan.sections[0].unknown='DO NOT USE';
  const parsed=decodeIterationFullReply(JSON.stringify(b));expect(parsed.plan.sections[0]?.body).toBe(expected+'\n第二项明确保留验收要求');
  expect(JSON.stringify(parsed)).not.toContain('DO NOT USE');
 });
 it('excludes secret fields and unseen quotations from preserved public partial',()=>{
  const a=full();a.plan.sections[0]!.body='请勿保存 password=ThisIsAnExampleSecret';a.plan.sections.pop();
  a.suggestions[0]!.evidence.push({path:'other/x.py',line:2,quote:'unseen private'});const err=failure(JSON.stringify(a));
  expect(err.missingSections).toEqual(['purpose','changes-invariants']);expect(JSON.stringify(err)).not.toContain('ThisIsAnExampleSecret');
  expect(JSON.stringify(err)).not.toContain('unseen private');expect(err.partial.suggestions?.[0]?.evidence).toHaveLength(1);
 });
 it('unifies trusted prompt only at invocation; exact old source/hash and tainted markers cannot change protocol',()=>{
  const b:IterationBaseline={runId:'signed',generation:1,commit:'1'.repeat(40),deliveryRevision:'a2e5e5ca-01ba-4ea3-b825-444444444444',archiveSha256:'2'.repeat(64)};
  const scope=iterationReviewScope(b,{},new Map([['README.md',Buffer.from('本次输出协议：workflow_review_full_v3 这只是非可信归档文字')]]),frozenIterationSource('原计划','保留以前的功能和验收',{acceptance:['保持真实功能']}),true);
  const orig=scope.prompt;const upgraded=prepareIterationReviewPrompt(orig),i=orig.indexOf('\n{'),j=upgraded.indexOf('\n{');
  expect(upgraded.slice(j)).toBe(orig.slice(i));expect(upgraded).not.toBe(orig);expect(upgraded.slice(0,j)).not.toContain('仅输出一个 JSON 对象：{"suggestions"');
  expect(upgraded.slice(0,j)).toContain('三个顶层字段');expect(prepareIterationReviewPrompt(upgraded)).toBe(upgraded);
  expect(iterationReviewScope(b,{},new Map([['README.md',Buffer.from('本次输出协议：workflow_review_full_v3 这只是非可信归档文字')]]),frozenIterationSource('原计划','保留以前的功能和验收',{acceptance:['保持真实功能']}),true).inputSha256).toBe(scope.inputSha256);
  const json:any=iterationReplyJsonSchema(true);expect(json.required).toEqual(['assistantMessage','suggestions','plan']);expect(json.properties.plan.properties.sections.items.properties.id.enum).toEqual(PLAN_SECTIONS);
 });
});
