import { describe, expect, it } from 'vitest';
import { readableReply } from '../src/lib/readable-reply';

describe('会议长回复的版式', () => {
  it('将旧中文回复里的独立问题和长段拆开，保留原内容', () => {
    const sentence = '本轮需要先核对离线刷新和弱网处理的验收范围。';
    const text = sentence.repeat(9) + '请确认。①是否需要登录？②是否接受离线查看？';
    const formatted = readableReply(text);
    expect(formatted).toContain('\n\n① 是否需要登录？\n\n② 是否接受离线查看？');
    expect(formatted.replace(/\s/g, '')).toBe(text);
  });

  it('将计算器需求的紧凑序号显示为列表，不拆数字、代码、链接或非连续编号', () => {
    expect(readableReply('要求：1) 输入3.14；2）保留历史；3) 清空')).toBe('要求：\n\n1. 输入3.14；\n2. 保留历史；\n3. 清空');
    for (const raw of ['示例 `f(1) g(2)`', '见 https://a.test/1)/2)', '公式：1) 单独括号', '要求：2) 第二项 4) 第四项']) {
      expect(readableReply(raw)).toBe(raw);
    }
  });

  it('保留 Markdown 标题、表格、链接和代码块', () => {
    const text = '### 结论\n\n- 保留[来源](https://example.com)\n\n| 用户 | 入口 |\n|---|---|\n| 学生 | 课表 |\n\n```ts\nconst value = "①";\n```';
    expect(readableReply(text)).toBe(text);
  });
});
