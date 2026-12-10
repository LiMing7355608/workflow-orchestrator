import { describe, expect, it } from 'vitest';
import { composeRunGoal, readRunSpec } from '../src/lib/run-spec';
function file(name: string, text: string | Uint8Array) {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer } as File;
}
describe('文件规格', () => {
  it('supports file-only runs and preserves name, whitespace, newlines and supplementary text', async () => {
    const f = file('已有规格.MD', ' # 标题\r\n需求\n');
    const attachment = { file: f, content: await readRunSpec(f) };
    expect(composeRunGoal('  ', [attachment])).toBe('规格文件：已有规格.MD\n # 标题\r\n需求\n');
    expect(composeRunGoal('补充', [attachment])).toContain('补充\n\n规格文件：');
    expect(composeRunGoal('  ', [])).toBe('');
  });
  it('rejects blank, binary, malformed UTF-8, oversized and unsupported files', async () => {
    for (const f of [file('a.txt','  '), file('a.md','\0abc'), file('a.txt',new Uint8Array([255])), file('a.txt','a'.repeat(98305)),file('a.pdf','pdf')]) {
      await expect(readRunSpec(f)).rejects.toThrow();
    }
  });
});
