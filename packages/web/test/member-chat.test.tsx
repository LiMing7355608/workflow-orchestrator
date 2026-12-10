import { renderToStaticMarkup } from 'react-dom/server';
import { it,expect } from 'vitest';
import { chooseMemberChannel, memberRows } from '../src/components/run/member-chat-model';
import { MemberChatRow } from '../src/components/run/MemberChatPanel';
import type { MemberChannel } from '../src/lib/api';
import type { WorkflowEvent } from '../src/types/workflow';

const node:MemberChannel={kind:'node',id:'task',available:true,title:'实作'};
const role:MemberChannel={kind:'role',id:'engineering',available:true,title:'工程师'};
const at='2026-01-01T14:11:12Z';
it('prefers explicit node, lets the user switch to a verified role, never fabricates bindings',()=>{
  expect(chooseMemberChannel([role,node],'','task')).toBe(node);
  expect(chooseMemberChannel([role,node],'role:engineering','task')).toBe(role);
  expect(chooseMemberChannel([],'role:engineering','task')).toBeUndefined();
});
it('orders private-thread public content and folds tools without sending raw payloads or hidden thoughts to the DOM',()=>{
  const ev=(id:string,nodeId:string,kind:WorkflowEvent['kind'],message:string)=>({id,at,nodeId,kind,type:'agent' as const,message});
  const events=[ev('1','task','tool','RAW ARGUMENT'),ev('2','task','status','SECRET STATUS'),ev('3','task','thinking','HIDDEN REASONING'),
    ev('4','other','result','OTHER NODE'),ev('5','task','summary','公开摘要正文')];
  const rows=memberRows(node,[{id:'u',at,role:'user',text:'用户问题'}],events);
  const html=rows.map(row=>renderToStaticMarkup(<MemberChatRow row={row} member="A" scope="node"/>)).join('');
  for(const x of ['用户问题','公开摘要正文','执行记录','<details'])expect(html).toContain(x);
  for(const x of ['RAW ARGUMENT','SECRET STATUS','HIDDEN REASONING','OTHER NODE','<details open'])expect(html).not.toContain(x);
  expect(rows.map(x=>x.kind)).toEqual(['message','activity','summary']);
});
it('does not show a former or substituted member’s identified task outputs',()=>{
  const event=(agent:string)=>({id:agent,at,nodeId:'task',kind:'text' as const,type:'agent' as const,message:agent,agent});
  const rows=memberRows(node,[],['former','Codex'].map(event),{id:'codex',label:'Codex'});
  expect(rows.map(x=>x.id)).toEqual(['e:Codex']);
});
it('only brands replies attributed to that member and renders recorded models, not a default',()=>{
  function reply(author:string, model?:string){
    const message={id:'m',role:'agent' as const,at,text:'ok',author,model};
    return renderToStaticMarkup(<MemberChatRow scope="role" member="Codex" memberId="codex" row={{id:'m',at,kind:'message',message}}/>);
  }
  expect(reply('Codex','recorded-v1')).toContain('data-agent-tone="ocean"');
  expect(reply('Codex','recorded-v1')).toContain('recorded-v1');
  expect(reply('Another')).toContain('data-agent-tone="neutral"');
  expect(reply('Another')).not.toContain('chat-model-chip');
});
it('separates role-channel output from task execution and other roles',()=>{
  const event=(nodeId:string)=>({id:nodeId,at,nodeId,kind:'text' as const,type:'agent' as const,message:nodeId});
  const rows=memberRows(role,[],['role-review-17','role-engineering-20','role-engineering2-2','task'].map(event));
  expect(rows.map(x=>x.id)).toEqual(['e:role-engineering-20']);
});