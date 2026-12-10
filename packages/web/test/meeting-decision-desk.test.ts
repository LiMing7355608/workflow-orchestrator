import { describe,expect,it } from 'vitest';
import { decisionDesk, adjudicationEvidence } from '../src/components/meetings/decision-desk';
import type { MeetingReviewRound, FocusedMeetingReview } from '../src/types/operations';

const base = {revision:1,messages:[],status:'running' as const};
const round:MeetingReviewRound={number:3,revision:1,phase:'review',members:['工程'],evidence:[{id:'e',kind:'agent',label:'工程核查',excerpt:'缺部署日志'}],
 proposal:{id:'p',text:'方案',evidenceIds:[]},votes:[{role:'工程',proposalId:'p',stance:'object',reasoning:'缺依据',blockers:['部署环境未定'],gaps:[],resolvedIds:[],evidenceIds:['e']}]};
describe('会议决策摘要',()=>{
 it('无需推测投票；把实际异议连回本轮依据',()=>{
   const result=decisionDesk({...base,reviewRounds:[round]});
   expect(result.agreed).toBe(false); expect(result.open[0]).toMatchObject({title:'部署环境未定',sources:[{label:'工程核查',text:'缺部署日志'}]});
 });
 it('历史共识不得盖过新约束或待人工问题',()=>{
   const past={...round,decision:{outcome:'converged' as const,reason:'记录',support:1,required:1,missing:[],gaps:[],objections:[]}};
   expect(decisionDesk({...base,reviewRounds:[past]}).agreed).toBe(true);
   expect(decisionDesk({...base,revision:2,reviewRounds:[past]})).toMatchObject({agreed:false,stale:true});
   expect(decisionDesk({...base,reviewRounds:[past],adjudications:[{id:'b',createdAt:'',round:3,reason:'',questions:[{id:'q',title:'选环境',question:'使用哪个环境？',evidenceIds:[]}]}]})).toMatchObject({agreed:false,adjudicate:true,next:'使用哪个环境？'});
 });
 it('复验通过、未决事项与整场共识分开',()=>{
   const focused:FocusedMeetingReview={number:2,phase:'delivered',reviewers:[],reviews:[],evidence:[],warnings:[],investigations:[],
     issues:['a','b'].map(id=>({id,title:id,question:id,impact:'blocking',kind:'fact',sources:[]})),
     checks:[{issueId:'a',by:'审查',verdict:'addressed',explanation:'查证',taskIds:[]}],openIssueIds:['b'],outcome:'unresolved'};
   expect(decisionDesk({...base,focused})).toMatchObject({agreed:false,confirmed:['a'],open:[{title:'b'}]});
 });
 it('历史报告不能替代新一轮未完成的复核',()=>{
   expect(decisionDesk({...base,reportOutcome:'converged',reviewRounds:[round]}).agreed).toBe(false);
 });
});
it('人工裁决引用同轮同流程证据，不串到同号的旧投票或另一轮',()=>{
  const make=(label:string)=>[{id:'e',kind:'host' as const,label,excerpt:label}];
  const focused:FocusedMeetingReview={number:2,evidence:make('当前'),phase:'issues',reviewers:[],reviews:[],investigations:[],checks:[],warnings:[]};
  const question={id:'q',title:'题',question:'？',evidenceIds:['e'],sourceIds:['s']};
  const room={focused,focusedHistory:[{...focused,number:1,evidence:make('旧研判')}],reviewRounds:[{...round,number:1,evidence:make('旧投票')}]};
  expect(adjudicationEvidence(room,{id:'b',round:1,reason:'',createdAt:'',questions:[question]})[0]?.label).toBe('旧研判');
  expect(adjudicationEvidence(room,{id:'b',round:1,reason:'',createdAt:'',questions:[{id:'q',title:'题',question:'？',evidenceIds:['e']}]})[0]?.label).toBe('旧投票');
});