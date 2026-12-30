import { renderToStaticMarkup } from 'react-dom/server';
import { expect,it } from 'vitest';
import { getRunDetail } from '../src/data/run-detail';
import { participantIdentity,runParticipants } from '../src/lib/run-participants';
import { ViewBar } from '../src/components/run/ViewBar';
import { NodeInspector } from '../src/components/run/NodeInspector';
import type { WorkflowNode } from '../src/types/workflow';

const base=getRunDetail('run-collab-core')!;
const at='2026-12-27T00:00:00Z';
const node=(id:string,patch:Partial<WorkflowNode>={}):WorkflowNode=>({...base.nodes.find(n=>n.type==='implement')!,id,title:id,type:'implement',agent:'OpenCode',agentId:'opencode',status:'completed',startedAt:at,dependsOn:[],executionModel:undefined,dispatch:undefined,modelSlot:undefined,...patch});
const noop=()=>{};
it('reports each actual model and client separately, with planned/unknown evidence and no fake human/system model',()=>{
 const nodes=[
  node('a',{executionModel:{model:'requested',requestedModel:'requested',reportedModel:'actual-provider/gpt-6-luna'}}),
  node('b',{executionModel:{model:'actual-provider/gpt-6-luna'}}),
  node('c',{executionModel:{model:'opencode-go/minimax-m4'},status:'running'}),
  node('d',{status:'pending',modelSlot:'I1',startedAt:undefined}),
  node('e',{agentId:'workbuddy',agent:'CodeBuddy CLI'}),
  node('f',{type:'approval',agentId:'approval',agent:'审批员',executionModel:{model:'never-a-human-model'}}),
  node('g',{type:'route',agentId:'router',agent:'系统编排',executionModel:{model:'never-a-system-model'}}),
 ];
 const grants={implement:[{agentId:'opencode',model:'planned-only'}],review:[{agentId:'opencode',model:'review'}]};
 const run={...base,nodes,modelGrants:grants};
 const rows=runParticipants(run);
 expect(rows.map(r=>r.count).reduce((a,b)=>a+b,0)).toBe(nodes.length);
 expect(rows.find(r=>r.model==='actual-provider/gpt-6-luna')).toMatchObject({count:2,reported:1,called:1});
 expect(rows.find(r=>r.model==='opencode-go/minimax-m4')).toMatchObject({count:1,running:1});
 expect(rows.find(r=>r.model==='planned-only')).toMatchObject({count:1,planned:1,called:0});
 expect(rows.find(r=>r.agentId==='workbuddy')).toMatchObject({count:1,unknown:1,model:undefined});
 expect(rows.filter(r=>r.kind!=='model').map(r=>r.model)).toEqual([undefined,undefined]);
 const html=renderToStaticMarkup(<NodeInspector run={run} node={null} onSelectNode={noop}/>);
 expect(html).toContain('GPT-6 Luna');expect(html).toContain('MiniMax M4');expect(html).toContain('OpenCode');
 expect(html).toContain('计划授权');expect(html).toContain('模型未记录');expect(html).toContain('人工审批');expect(html).toContain('系统编排');
 expect(html).not.toContain('never-a-human-model');expect(html).not.toContain('never-a-system-model');
});
it('never mistakes old attempts or a mismatched assigned agent for a current dispatch',()=>{
 const dispatch={agentId:'opencode',agentLabel:'OpenCode',at,trigger:'automatic',requestedModel:'on-call',modelSource:'role',policy:'default',resumed:false} as const;
 expect(participantIdentity(node('actual',{dispatch}))).toMatchObject({model:'on-call',basis:'dispatched'});
 expect(participantIdentity(node('old',{dispatch,startedAt:'2026-12-27T01:00:00Z'}))).toMatchObject({basis:'unknown'});
 expect(participantIdentity(node('wrong',{dispatch,agentId:'codex'}))).toMatchObject({basis:'unknown'});
});
it('keeps PM accessible, hides zero, caps visible digits while preserving true receipt count',()=>{
 const render=(unread:number)=>renderToStaticMarkup(<ViewBar unread={unread} value="plan" onChange={noop} onOpenDialogue={noop} onOpenContext={noop} contextOpen={false} nodeCount={7} eventCount={1}/>);
 expect(render(0)).not.toContain('pm-unread');
 expect(render(-1)).not.toContain('pm-unread');
 expect(render(5)).toContain('aria-label="5 条新回执"');
 expect(render(123)).toContain('aria-label="123 条新回执"');expect(render(123)).toContain('>99+</b>');
 expect(render(123)).toContain('aria-label="PM 对话"');
});
