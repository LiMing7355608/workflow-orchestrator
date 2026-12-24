import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AgentCard } from '../src/components/agents/AgentCard';
import { seedAgents } from '../src/data/agents';
import type { AgentAvailability } from '../src/types/agent';

const verification = { ready:'已验证', installed:'待验证', missing:'未安装' } as const;
it.each(Object.keys(verification) as AgentAvailability[])('reports real %s verification independently from scheduler eligibility', status => {
  for (const enabled of [false, true]) {
    const profile = { ...seedAgents[0]!, availability:status, enabled, label:'有很长名称的本地客户端' };
    const html = renderToStaticMarkup(<AgentCard profile={profile} onToggle={() => {}} onCheck={async () => {}}/>);
    const indicator = html.match(/<span class="directory-verification"[^>]*>(.*?)<\/span>/s)?.[0];
    expect(indicator).toContain('data-verification="' + status + '"');
    expect(indicator).toContain(verification[status]);
    expect(html).toMatch(new RegExp('role="switch"[^>]*aria-checked="' + enabled + '"'));
    expect(html.includes('aria-label="测试调用 ·')).toBe(status !== 'missing');
    expect(html).toContain('<details class="directory-details"><summary aria-label="命令、能力与权限 ·');
    expect(html).not.toContain('<details open');
  }
});

it('does not expose a live test or local refresh while showing disconnected examples', () => {
  const profile = { ...seedAgents.find(a => a.id === 'dsh-acp')!, enabled:true, availability:'ready' as const };
  const html = renderToStaticMarkup(<AgentCard profile={profile} onToggle={() => {}} toggleDisabled/>);
  expect(html).toMatch(/<button[^>]*role="switch"[^>]*disabled/);
  expect(html).not.toContain('aria-label="测试调用');
  expect(html).not.toContain('aria-label="同步本机模型');
});
