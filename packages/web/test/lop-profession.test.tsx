import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentMood } from '../src/components/agents/AgentMood';
import { lopProfessionalFace, meetingLopProfession } from '../src/components/agents/LopProfession';

const professions = [
  ['主持人', 'host'], ['产品策略负责人', 'product'], ['桌面交互设计负责人', 'design'], ['桌面客户端技术负责人', 'engineering'],
  ['内容生态与社区运营负责人', 'community'], ['商业化与增长负责人', 'growth'], ['风险与反方评审官', 'risk'], ['测试工程师', 'verification'],
] as const;

describe('会议 Lop 的职业与实时状态', () => {
  it('以职责而非位置决定脸谱，未知或宽泛混合职责保持中性', () => {
    for (const [name, job] of [...professions].reverse()) expect(meetingLopProfession(name, false)).toBe(job);
    expect(meetingLopProfession('议程编写', true)).toBe('host');
    expect(meetingLopProfession('UX Designer', false)).toBe('design');
    expect(meetingLopProfession('Backend Engineer', false)).toBe('engineering');
    expect(meetingLopProfession('产品与后端开发', false)).toBeUndefined();
    expect(meetingLopProfession('自定义顾问', false)).toBeUndefined();
  });

  it('large portraits have a single stable coat below the face and distinct stitched role uniforms; small glyphs stay simple', () => {
    const neckline = new Set<string>();
    for (const [, job] of professions) {
      const icon = renderToStaticMarkup(<AgentMood state="running" profession={job}/>);
      const portrait = renderToStaticMarkup(<AgentMood state="running" profession={job} portrait/>);
      expect(icon).not.toContain('lop-tailored-coat');
      expect(portrait).toContain('data-lop-portrait="true"');
      expect(portrait.indexOf('lop-tailored-coat')).toBeLessThan(portrait.indexOf('lop-coat"'));
      const seam = portrait.match(/class="lop-stitch" d="([^"]+)"/)?.[1];
      expect(seam).toBeTruthy();
      neckline.add(seam!);
    }
    expect(neckline.size).toBe(professions.length);
  });

  it('工作和已返回对应独立脸谱，失败等状态继续使用优先级更高的通用表情', () => {
    for (const mood of ['running', 'reviewing', 'completed'] as const) {
      const faces = professions.map(([, job]) => JSON.stringify(lopProfessionalFace(job, mood)));
      expect(new Set(faces).size).toBe(professions.length);
    }
    for (const [, job] of professions) {
      expect(lopProfessionalFace(job, 'running')).not.toEqual(lopProfessionalFace(job, 'completed'));
      for (const mood of ['failed', 'interrupted', 'pending', 'waiting', 'queued', 'skipped'] as const) {
        expect(lopProfessionalFace(job, mood)).toBeUndefined();
      }
      const render = (state: 'running' | 'completed') => renderToStaticMarkup(<AgentMood state={state} profession={job} />);
      expect(render('running')).toContain('data-lop-role="' + job + '"');
      expect(render('completed')).not.toContain('class="lop-role-prop"');
      // The same coat is shared across expressions; the face is not swapped
      // for a profession icon or animated with the body.
      const coat = (html: string) => html.match(/data-lop-outline="true" d="([^"]+)"/)?.[1];
      expect(coat(render('running'))).toBeTruthy();
      expect(coat(render('running'))).toBe(coat(render('completed')));
      expect(render('completed')).not.toContain('data-arrival=');
    }
  });
});
