import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ReasoningBadge } from '../src/components/agents/ReasoningBadge';
import { AgentCard } from '../src/components/agents/AgentCard';
import { seedAgents } from '../src/data/agents';
import type { ReasoningReceipt } from '../src/types/operations';

const render = (value?: ReasoningReceipt) => renderToStaticMarkup(<ReasoningBadge value={value} />);

it('gives every explicit thinking depth a different shape without losing the text', () => {
  ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].forEach((level, index) => {
    const label = ['极低', '低', '中', '高', '超高', '最高'][index]!;
    const html = render({ level, label, mode:'fixed' });
    expect(html).toContain('思考 ' + label);
    expect(html).toContain('data-strength="' + (index+1) + '"');
    expect(html.match(/opacity="1"/g)).toHaveLength(index + 1);
    expect(html).toContain('aria-hidden="true"');
  });
});

it('keeps automatic changes traceable and does not guess a depth for unranked settings', () => {
  expect(render()).toBe('');
  for (const level of [undefined, 'off', 'none', 'on', 'vendor-custom']) {
    expect(render({ level, label:'高', mode:'automatic' })).not.toContain('data-strength');
  }
  expect(render({ level:'high', label:'客户端默认', mode:'default' })).not.toContain('data-strength');
  const html = render({ level:'high', label:'高', mode:'raised', previous:'低', reason:'需要再次复核' });
  expect(html).toContain('自主升档 低 → 高');
  expect(html).toContain('需要再次复核');
  expect(html).toContain('data-strength="4"');
});

it('keeps source details out of the footer and offers a test only for installed clients', () => {
  for (const availability of ['installed','missing'] as const) {
    const profile={...seedAgents[0]!, availability, version:'v1.2.3', source:'fixture-link', enabled:false};
    const html=renderToStaticMarkup(<AgentCard profile={profile} onToggle={()=>{}} onCheck={async()=>{}} />);
    expect(html).toContain('agent-client-footer');
    expect(html).toContain('v1.2.3');
    expect(html).not.toContain('vv1.2.3');
    const details=html.slice(html.indexOf('<details'),html.indexOf('</details>'));
    expect(details).toContain('fixture-link');
    const footer=html.slice(html.indexOf('agent-client-footer'));
    expect(footer.includes('测试调用')).toBe(availability==='installed');
    expect(footer).not.toContain('fixture-link');
  }
});
