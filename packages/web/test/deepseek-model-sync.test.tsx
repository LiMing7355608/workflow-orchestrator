import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentCard } from '../src/components/agents/AgentCard';
import { seedAgents } from '../src/data/agents';
import { checkAgent, fetchAgentModels } from '../src/lib/api';

afterEach(() => vi.unstubAllGlobals());

it('offers a non-prompt DeepSeek sync separately from the explicit inference test, only on a live installed client', async () => {
  const installed = { ...seedAgents.find(a => a.id === 'dsh-acp')!, enabled: true, availability:'installed' as const };
  const onCheck = async () => {};
  const render = (profile = installed, live = true) => renderToStaticMarkup(<AgentCard profile={profile} onToggle={()=>{}} onCheck={live ? onCheck : undefined}/>);
  const text = render();
  expect(text).toContain('同步本机模型');
  expect(text).toContain('不发送提示词');
  expect(text).toContain('测试调用');
  expect(render(installed,false)).not.toContain('同步本机模型');
  expect(render({...installed,id:'workbuddy'})).not.toContain('同步本机模型');
  expect(render({...installed,enabled:false})).toContain('启用客户端后可同步目录');
  const fetch = vi.fn(async (_url:string, _init:RequestInit)=> Response.json({ models:[] }));
  vi.stubGlobal('fetch',fetch);
  await fetchAgentModels('dsh-acp',true);
  await checkAgent('dsh-acp');
  expect(fetch.mock.calls.map(([url,init])=>[url,init.method])).toEqual([
    ['/api/agents/dsh-acp/models?refresh=true','GET'],['/api/agents/dsh-acp/check?scope=local','POST']
  ]);
});
