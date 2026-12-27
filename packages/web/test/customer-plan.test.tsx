import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { checkedReadingVisual, checkedReceiptNote, readingNotices } from '../src/lib/visual-reading';
import { CustomerPlan } from '../src/components/meetings/CustomerPlan';
import { rememberReaderPosition, takeReaderPosition } from '../src/lib/document-return';
import { ChairReceipt } from '../src/components/meetings/ChairReceipt';
import type { MeetingReadingVisual } from '../../core/src/meeting-reading-visual';
import { meetingTimeline } from '../src/components/meetings/meeting-timeline';
import type { MeetingView } from '../src/types/operations';
const visual:MeetingReadingVisual={version:1,origin:'chair',overview:'让读者在柜台借还。',decisions:[{topic:'借还',detail:'扫码登记',status:'planned'},{topic:'续借次数',detail:'请确认次数。',status:'pending'}],
 flow:{kind:'sequence',items:[{title:'查找图书'},{title:'登记借出'},{title:'显示到期日'}]},deliverables:['柜台借阅台'],milestones:[{label:'柜台试用',outcome:'可借还',conditional:true}],
 examples:[{title:'归还图书',action:'扫描书号',result:'书籍可借',conditional:true}]};
const markdown='# 借阅方案\n\n> 示例回放，不是实测结果。\n\n> 有条件交付。\n\n## 使用\n\n1. 借书。';
const html=(v:MeetingReadingVisual)=>renderToStaticMarkup(<CustomerPlan visual={v} markdown={markdown} title="借阅方案" round={3}/>);
describe('可核对的客户图文版',()=>{
 it('校验格式并在任何损坏、超限或未知值时回退，而不是拼接一半流程',()=>{
  expect(checkedReadingVisual(visual)).toBe(visual);
  for(const v of [undefined,null,[],{...visual,version:2},{...visual,flow:{kind:'unknown',items:[]}},{...visual,flow:{kind:'sequence',items:[{title:null}]}},{...visual,deliverables:[5]},{...visual,examples:new Array(31).fill(visual.examples[0])},{...visual,milestones:[{...visual.milestones[0],conditional:'yes'}]}])expect(checkedReadingVisual(v)).toBeUndefined();
 });
 it('图标是本地装饰、流程是真正有顺序的列表、表格有表头，示例与条件明确',()=>{
  const s=html(visual);expect(s).not.toContain('请确认次数');for(const k of ['<figure','<ol','brief-sequence','<table','scope="col"','scope="row"','操作示例','预期看到','不是成品截图或实测结果','有前置条件','项条件见会议复核','柜台借阅台','示例回放','有条件交付'])expect(s).toContain(k);
 });
 it('术语释义只在有数据时显示，超量退回；回群聊时只接受同一目标的一次阅读位置',()=>{
  const t={abbr:'CSV',meaning:'交换表格的文本格式。'};expect(html({...visual,terms:[t]})).toContain('交换表格的文本格式。');expect(html(visual)).not.toContain('文中用到的词');expect(checkedReadingVisual({...visual,terms:new Array(7).fill(t)})).toBeUndefined();
  rememberReaderPosition('a',2,15);expect(takeReaderPosition('b')).toBeUndefined();expect(takeReaderPosition('a')).toBeUndefined();
  rememberReaderPosition('a',2,15);expect(takeReaderPosition('a')?.offset).toBe(15);expect(takeReaderPosition('a')).toBeUndefined();
 });
 it('独立场景没有顺序与箭头，无来源时不填任何示例或阶段',()=>{
  const s=html({...visual,flow:{kind:'scenarios',items:[{title:'咨询借阅'},{title:'查看通知'}]},decisions:[],milestones:[],examples:[],deliverables:[]});
  expect(s).toContain('brief-scenarios');expect(s).not.toContain('brief-sequence');expect(s).not.toContain('操作示例');expect(s).not.toContain('分阶段能看到什么');
 });
 it('模型字段只以文本呈现，保留未知来源与条件提醒',()=>{
  const s=html({...visual,overview:'<img src=x onerror=oops>'});expect(s).toContain('&lt;img');expect(s).not.toMatch(/<img\b/i);
  expect(readingNotices(markdown)).toEqual(['示例回放，不是实测结果。','有条件交付。']);
  expect(readingNotices('# a\n\n## 正文\n\n> 段内引述')).toEqual([]);
 });
 it('精简历史记录、缺少回执或歧义快照不能挂上成员摘要，也不能阻断群聊',()=>{
  const m={messages:[{id:'m',at:'2026-01-02',kind:'agent',author:'柜台',text:'先登记。',round:3}],focused:{number:3}} as unknown as MeetingView;
  expect(meetingTimeline(m,[])[0]?.chairNote).toBeUndefined();
  const complete={number:3,reviews:[{author:'柜台',approach:'先登记。',note:{suggestion:'先登记。'}}]};
  expect(meetingTimeline({...m,focused:complete,focusedHistory:[complete]} as MeetingView,[])[0]?.chairNote).toBeUndefined();
 });
 it('首页保留交付限制提示，长表折起并保留准确的剩余条数',()=>{
  const v={...visual,decisions:Array.from({length:11},()=>visual.decisions[0]!),moreDecisions:4};
  const source=markdown+'\n\n## 交付限制\n\n- 仍需柜台现场确认。\n\n## 依据\n\n留档。';
  const s=renderToStaticMarkup(<CustomerPlan visual={v} markdown={source} title="借阅方案" round={3}/>);
  expect(s).toContain('交付有限制');expect(s).toContain('仍需柜台现场确认。');expect(s).toContain('项安排');expect(s).toContain('项未列在图表中');
  expect(checkedReadingVisual({...v,moreDecisions:-2})).toBeUndefined();
 });
 it('只有同轮、同人且原文完全匹配的独立回执才可绑定，保留成员原话',()=>{
  const original='先从柜台借还开始。';const note={suggestion:original,question:'是否支持续借？'};
  const m={messages:[{id:'m',at:'2026-01-02',kind:'agent',author:'柜台',text:original,round:3}],focused:{number:3,reviews:[{author:'柜台',approach:original,note}]}} as unknown as MeetingView;
  expect(meetingTimeline(m,[])[0]?.chairNote).toEqual(note);
  for(const patch of [{round:2},{author:'其他'},{text:original+' 另一个版本'},{kind:'human'}])expect(meetingTimeline({...m,messages:[{...m.messages[0]!,...patch}]} as MeetingView,[])[0]?.chairNote).toBeUndefined();
  expect(checkedReceiptNote({...note,question:42})).toBeUndefined();
  const s=renderToStaticMarkup(<ChairReceipt note={note} text={original}/>);expect(s).toContain('给主持人的回执');expect(s).toContain('查看成员原话');expect(s).toContain('<details>');expect(s).not.toContain('已验证');
 });
});
