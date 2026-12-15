import { renderToStaticMarkup } from 'react-dom/server';
import { it,expect } from 'vitest';
import { chooseMemberChannel, memberDraftKey, memberRows } from '../src/components/run/member-chat-model';
import { MemberChatRow } from '../src/components/run/MemberChatPanel';
import type { MemberChannel } from '../src/lib/api';
import type { WorkflowEvent } from '../src/types/workflow';

const node:MemberChannel={kind:'node',id:'task',available:true,title:'实作'};
const role:MemberChannel={kind:'role',id:'engineering',available:true,title:'工程师'};
const at='2026-01-01T14:11:12Z';
it('keeps unsent notes isolated by run, member, role and task even when ids match',()=>{
  const sameId={...node,id:role.id};
  const key=memberDraftKey('r','a',role);
  expect(memberDraftKey('r','a',{...role,title:'已改名'})).toBe(key);
  expect([memberDraftKey('other','a',role), memberDraftKey('r','b',role), memberDraftKey('r','a',sameId)])
    .not.toContain(key);
});
it('displays a recovered incomplete role answer without treating it as a completed reply',()=>{
  const message={id:'prompt',at,text:'我的问题',role:'user' as const,interrupted:true,savedPartial:'这是已保留的半句'};
  const rows=memberRows(role,[message],[]);
  const html=renderToStaticMarkup(<MemberChatRow row={rows[0]!} member="模型" scope="role"/>);
  expect(html).toContain('未完成回复');
  expect(html).toContain('这是已保留的半句');
  expect(html).toContain('不会自动重发');
  expect(html).not.toContain('data-agent-reply');
});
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
it('uses the shared sender line, preserving custom logos only on attributed messages', () => {
  const row = (author?: string, kind: 'user' | 'agent' | 'system' = 'agent') => {
    const message = { id: 'event', at, text: '保留离线提交', role: kind, author, model: '["vendor-id","recorded-v2"]' };
    return renderToStaticMarkup(<MemberChatRow scope="role" member="定制客户端" memberId="custom" memberLogo="/logos/custom.svg"
      row={{ id: 'event', at, kind: 'message', message }} />);
  };
  expect(row('custom')).toContain('/logos/custom.svg');
  expect(row('custom')).toContain('recorded-v2');
  expect(row('custom')).not.toContain('vendor-id');
  expect(row('之前的成员')).not.toContain('/logos/custom.svg');
  expect(row()).toContain('未记录发言成员');
  expect(row()).not.toContain('定制客户端');
  expect(row('我', 'user')).toContain('data-chat-face="user"');
  expect(row('我', 'user')).not.toMatch(/agent-brand-avatar|recorded-v2/);
  expect(row('通知', 'system')).not.toMatch(/chat-face|recorded-v2/);
});
it('separates role-channel output from task execution and other roles',()=>{
  const event=(nodeId:string)=>({id:nodeId,at,nodeId,kind:'text' as const,type:'agent' as const,message:nodeId});
  const rows=memberRows(role,[],['role-review-17','role-engineering-20','role-engineering2-2','task'].map(event));
  expect(rows.map(x=>x.id)).toEqual(['e:role-engineering-20']);
});