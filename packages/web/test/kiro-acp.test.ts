import { expect, it } from 'vitest';
import { findAgent, formatCommand } from '../src/data/agents';

it('Kiro shows the same restricted ACP server command in offline settings', () => {
  const profile = findAgent('kiro-acp')!;
  expect(profile.enabled).toBe(false);
  expect(formatCommand(profile)).toBe('kiro-cli acp --agent-engine v3 --workspace-trust=untrusted');
  expect(formatCommand(findAgent('copilot-acp')!)).toBe('copilot --acp --stdio');
  expect(formatCommand(findAgent('gemini')!)).toContain('< prompt.txt');
});

it('Vibe exposes a disabled, stdio-only client without automatic trust, setup or resume', () => {
  const profile = findAgent('vibe-acp')!;
  expect(profile).toMatchObject({ enabled: false, availability: 'missing', transport: 'acp',
    capabilities: { resume: false }, launch: { bin: 'vibe-acp', args: [], stdin: true } });
  expect(profile.note).toContain('已有工具授权仍由 Vibe 管理');
  for (const policy of ['default', 'auto', 'accept-edits', 'bypass-permissions'] as const) {
    expect(formatCommand(profile, policy)).toBe('vibe-acp');
  }
});
