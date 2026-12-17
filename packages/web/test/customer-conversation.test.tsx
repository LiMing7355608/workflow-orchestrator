import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect,it } from 'vitest';
import { AgentReply, ReplyScope } from '../src/components/run/AgentReply';
import { ConversationEntryItem } from '../src/components/run/ConversationBubbles';
import { ConversationProgress } from '../src/components/run/ConversationProgress';
import { NodeTimeline } from '../src/components/run/NodeTimeline';
import { customerReply,readableCopy } from '../src/lib/customer-reply';
import type {WorkflowEvent,WorkflowNode,WorkflowRunDetail} from '../src/types/workflow';

const review=JSON.stringify({summary:'主要功能可行，但需要补充验收。',findings:[
  {severity:'required',text:'支付失败时保留购物车。',nodeIds:['checkout-api']},
  {severity:'suggestion',text:'输入错误提示太笼统。',suggestion:'说明金额必须大于零。',nodeIds:['unknown-node']}
],reasoning:'PRIVATE_CHAIN',rawInput:'RAW_SECRET'});
const node={id:'checkout-api',title:'订单结算接口',description:'验证输入',agent:'工程师',type:'implement',status:'running',attempts:1,files:[],dependsOn:[]} as WorkflowNode;
const at='2026-12-01T00:00:00.000Z';
const event=(kind:WorkflowEvent['kind'],message:string):WorkflowEvent=>({id:kind!,type:'agent',kind,message,at,agent:'工程师'});
const run={id:'r',nodes:[node],events:[]} as unknown as WorkflowRunDetail;
it('distinguishes the operator, coordinator and unbranded node without inventing a model', () => {
  function line(role: 'user' | 'orchestrator' | 'agent') {
    return renderToStaticMarkup(<ConversationEntryItem entry={{id:'turn',at,role,text:'更新离线策略',interrupt:role==='user'}}
      interruptLabel="打断拆解" outputsLabel="拆解过程"/>);
  }
  expect(line('user')).toContain('data-chat-face="user"');
  expect(line('user')).toContain('打断拆解');
  expect(line('orchestrator')).toContain('data-chat-face="orchestrator"');
  expect(line('orchestrator')).toContain('PM 编排器');
  expect(line('agent')).toContain('任务执行者');
  expect(line('agent')).not.toMatch(/chat-model-chip|<img/);
});
it('only offers reply actions beside a readable response', () => {
  const show = (text: string) => renderToStaticMarkup(<AgentReply text={text} action={<button>提交建议给总控</button>} />);
  expect(show('先保存，再上传')).toMatch(/<footer[^>]*>.*复制正文.*提交建议给总控.*<\/footer>/);
  expect(show('')).not.toContain('提交建议给总控');
});
it('renders the saved control conversation and live control output with conclusions, actions and node names instead of JSON',()=>{
  const html=renderToStaticMarkup(<ReplyScope run={run}>
    <ConversationEntryItem entry={{id:'c',at,role:'orchestrator',text:review}} interruptLabel="" outputsLabel=""/>
    <ConversationProgress events={[event('result',review),event('thinking','PRIVATE_CHAIN')]} scope="control"/>
  </ReplyScope>);
  for(const s of ['审查结论','必须修改','支付失败时保留购物车','改进建议','金额必须大于零','订单结算接口','unknown-node','最终回复']) expect(html).toContain(s);
  for(const s of ['PRIVATE_CHAIN','RAW_SECRET','&quot;findings','原始回复'])expect(html).not.toContain(s);
});
it('renders node public reply and official summary through the actual timeline; private thoughts are absent',()=>{
  const rows=[event('summary','已核对三条验收条件。'),event('text','实现了订单校验。'),event('thinking','PRIVATE_CHAIN')].map(e=>({...e,nodeId:node.id}));
  const html=renderToStaticMarkup(<ReplyScope run={run}><NodeTimeline runId="r" node={node} events={rows}/></ReplyScope>);
  for(const s of ['模型公开摘要','已核对三条验收条件。','模型公开输出','实现了订单校验。'])expect(html).toContain(s);
  expect(html).not.toContain('PRIVATE_CHAIN');
});
it('copies only public material and handles fenced, partial and historic model/tool envelopes',()=>{
  expect(readableCopy(customerReply(review),id=>id)).not.toContain('PRIVATE_CHAIN');
  expect(customerReply('以下是结果：\n```json\n'+review+'\n```').sections).toHaveLength(2);
  const history=JSON.stringify({type:'assistant',message:{content:[{type:'thinking',thinking:'PRIVATE_CHAIN'},{type:'text',text:'公开正文'}]}});
  expect(customerReply(history).summary).toBe('公开正文');
  expect(customerReply('<think>PRIVATE_CHAIN</think>正文').summary).toBe('正文');
  const partial=renderToStaticMarkup(<AgentReply active text={'{"findings":[{"text":"partial'}/>);
  expect(partial).toContain('正在接收');expect(partial).not.toContain('partial');
});
