import { expect, it } from 'vitest';
import { findAgent, formatCommand } from '../src/data/agents';

it('Kiro shows the same restricted ACP server command in offline settings', () => {
  const profile = findAgent('kiro-acp')!;
  expect(profile.enabled).toBe(false);
  expect(formatCommand(profile)).toBe('kiro-cli acp --agent-engine v3 --workspace-trust=untrusted');
  expect(formatCommand(findAgent('copilot-acp')!)).toBe('copilot --acp --stdio');
  expect(formatCommand(findAgent('gemini')!)).toContain('< prompt.txt');
});
