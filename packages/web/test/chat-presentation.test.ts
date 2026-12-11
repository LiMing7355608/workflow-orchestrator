import { describe, expect, it } from 'vitest';
import { chatModelId, chatModelLabel, objectiveSummary } from '../src/lib/chat-presentation';

describe('workflow chat presentation', () => {
  it('uses the ACP model name without showing its provider tuple', () => {
    expect(chatModelId(' ["deepseek-official","deepseek-flash"] ')).toBe('deepseek-flash');
    expect(chatModelLabel('["deepseek-official","deepseek-flash"]')).toBe('DeepSeek Flash');
    expect(chatModelLabel('deepseek-v4.1-flash')).toBe('DeepSeek v4.1 Flash');
    expect(chatModelLabel('openai/gpt-codex')).toBe('openai/gpt-codex');
  });
  it('does not treat incomplete JSON as a model or invent a fallback', () => {
    expect(chatModelLabel('["deepseek-official"')).toBe('模型未识别');
    expect(chatModelLabel('["provider", 99]')).toBe('模型未识别');
    expect(chatModelLabel(undefined)).toBeUndefined();
  });
  it('removes only a repeated heading and keeps meaningful monitor context', () => {
    const title = '桌面例子 — 设计规格';
    expect(objectiveSummary(title, '# ' + title)).toBe('');
    expect(objectiveSummary(title, '## ' + title + '\r\n\r\n实际要求')).toBe('实际要求');
    expect(objectiveSummary(title, '# 不同内容\n保留文字')).toBe('# 不同内容\n保留文字');
  });
});
