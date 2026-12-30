import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MeetingRoleMark, meetingRoleKind } from '../src/components/agents/MeetingRoleMark';
import { AgentMood } from '../src/components/agents/AgentMood';

const professions = [
  ['主持人', 'host'], ['离线部署架构师', 'architecture'], ['离线交付与运维工程师', 'operations'], ['产品策略负责人', 'product'], ['桌面交互设计负责人', 'design'], ['桌面客户端技术负责人', 'engineering'],
  ['内容生态与社区运营负责人', 'community'], ['商业化与增长负责人', 'growth'], ['风险与反方评审官', 'risk'], ['测试工程师', 'verification'],
] as const;

describe('会议职业图标', () => {
  it('仅使用角色名判定职业；未知或混合职责保持中性', () => {
    for (const [name, job] of [...professions].reverse()) expect(meetingRoleKind(name, false)).toBe(job);
    expect(meetingRoleKind('议程编写', true)).toBe('host');
    expect(meetingRoleKind('UX Designer', false)).toBe('design');
    expect(meetingRoleKind('Backend Engineer', false)).toBe('engineering');
    expect(meetingRoleKind('DevOps Engineer', false)).toBe('operations');
    expect(meetingRoleKind('Enterprise Architect', false)).toBe('architecture');
    expect(meetingRoleKind('架构与运维负责人', false)).toBeUndefined();
    expect(meetingRoleKind('产品与后端开发', false)).toBeUndefined();
    expect(meetingRoleKind('自定义顾问', false)).toBeUndefined();
  });

  it('all meeting role categories have different static glyphs, neutral fallback has no portrait or emoji', () => {
    const icons = new Set<string>();
    for (const role of [...professions.map(([, job]) => job), undefined]) {
      const html = renderToStaticMarkup(<MeetingRoleMark role={role} />);
      expect(html).toContain('data-member-role="' + (role ?? 'general') + '"');
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain('focusable="false"');
      expect(html).not.toMatch(/data-mood|data-lop-|agent-mood|<img|<animate|[\p{Extended_Pictographic}]/u);
      const glyph = html.match(/<svg[^>]*>([\s\S]+)<\/svg>/)?.[1];
      expect(glyph).toBeTruthy();
      icons.add(glyph!);
    }
    expect(icons.size).toBe(professions.length + 1);
  });

  it('only the global companion retains the expressive drawing, not a member symbol', () => {
    const html = renderToStaticMarkup(<AgentMood state="completed" companion />);
    expect(html).toContain('data-lop-companion="true"');
    expect(html).toContain('data-lop-outline="true"');
    expect(html).not.toContain('meeting-role-icon');
  });
});
