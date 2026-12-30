import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {it,expect} from 'vitest';
import {PanelSurface} from '../src/components/run/OrchestratorPanel';
import type {OwnerReviewView,WorkflowRunDetail} from '../src/types/workflow';
const view:OwnerReviewView={token:'a'.repeat(64),approvalId:'same-approval',graphVersion:4,reviewCallId:'source-native',requestId:'same-pm',pm:'PM Fixture',
  reviewer:'Reviewer Fixture',reason:'Only revise the index.',quality:'Bound release checks',cost:'One worker',issues:[{nodeId:'data',reason:'Index evidence missing',basis:'Independent PM basis'}],
  roots:['data'],reset:['data'],revalidate:['review'],canRerun:true,canWaive:true,originalVerdict:'changes_requested'};
const sample={id:'run-fixture',stage:'execute',status:'waiting_for_boss',title:'scope test',graphVersion:4,workspaceRoot:'',goal:'goal',
 nodes:[{id:'data',title:'索引',type:'implement',dependsOn:[],status:'completed'},{id:'review',title:'独立复核',type:'review',dependsOn:['data'],status:'waiting_approval'}],
 edges:[],events:[],conversation:[{id:'real-receipt',role:'orchestrator',at:'2026-12-12T04:00:00Z',text:'真实回执文本'}],nodeConversations:{}} as unknown as WorkflowRunDetail;
const html=(v?:OwnerReviewView)=>renderToStaticMarkup(<MemoryRouter><PanelSurface run={{...sample,ownerReviewChoices:v?{review:v}:undefined}} onClose={()=>{}} onRunChanged={()=>{}}/></MemoryRouter>);
it('puts one actionable question IN the original PM stream after the existing real receipt, not an approval tab',()=>{
 const markup=html(view),start=markup.indexOf('aria-label="消息记录"'),receipt=markup.indexOf('真实回执文本'),question=markup.indexOf('是否按建议重跑'),end=markup.indexOf('workflow-composer',start);
 expect(start).toBeGreaterThan(0);expect(receipt).toBeGreaterThan(start);expect(question).toBeGreaterThan(receipt);expect(end).toBeGreaterThan(question);
 expect(markup.match(/data-pm-owner-review/g)).toHaveLength(1);
 for(const s of ['PM Fixture','Reviewer Fixture','索引','同意跳过，不重跑','同意按建议重跑','继续暂停'])expect(markup).toContain(s);
 expect(html()).not.toContain('data-pm-owner-review');
});
it('after waiver, only conditional approval remains; after merge shows an actual separate downloadable artifact',()=>{
 const trial={gateId:'owner',mergeId:'merge',projection:'b'.repeat(64),stage:'pending' as const};
 const a=html({...view,outcome:'waive',trial,decisionToken:view.token});
 expect(a).toContain('确认条件验收，交由编排器合并');expect(a).not.toContain('同意按建议重跑');
 expect(html({...view,outcome:'waive',trial:{...trial,stage:'merged',package:{digest:'x',bytes:220,fileCount:2}}})).toContain('/conditional-archive');
});
