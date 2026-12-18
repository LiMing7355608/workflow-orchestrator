import type { LopMood } from './AgentMood';

export type LopProfession = 'host' | 'product' | 'design' | 'engineering' | 'community' | 'growth' | 'risk' | 'verification';

const jobNames: [LopProfession, RegExp][] = [
  ['host', /^(?:主持人?|会议主持|facilitator|moderator|host|pm|项目经理|编排器)$/iu],
  ['risk', /风险|反方|合规|安全审查|\b(?:risk|compliance|critic|red team)\b/iu],
  ['verification', /验收|测试|质量保证|质检|评审|审查|\b(?:qa|test(?:er|ing)?|review(?:er)?)\b/iu],
  ['community', /社区|内容生态|用户运营|\b(?:community|content|editor)\b/iu],
  ['growth', /商业化|增长|营销|数据分析|\b(?:growth|marketing|monetization|analyst)\b/iu],
  ['design', /交互设计|体验设计|视觉设计|设计师|界面设计|^设计$|\b(?:ux|ui|design(?:er)?)\b/iu],
  ['engineering', /客户端|技术|开发|工程师|架构|实现|\b(?:engineer(?:ing)?|developer|architect|frontend|backend)\b/iu],
  ['product', /产品|策略|策划|规划|\b(?:product|strateg(?:y|ist)|planner)\b/iu],
];

/** Only the member's role title, not model, provider, roster order, or prompt content. */
export function meetingLopProfession(name: string, isHost: boolean): LopProfession | undefined {
  if (isHost) return 'host';
  const title = name.normalize('NFKC').trim();
  if (/^(?:测试工程师|QA Engineer|Test Engineer|Quality Engineer)$/iu.test(title)) return 'verification';
  const matches = jobNames.filter(([, pattern]) => pattern.test(title)).map(([job]) => job);
  // Explicit specialist combinations: risk review and desktop interaction design.
  if (matches.includes('risk') && matches.every(job => job === 'risk' || job === 'verification')) return 'risk';
  if (matches.includes('design') && matches.every(job => job === 'design' || job === 'engineering')) return 'design';
  return matches.length === 1 ? matches[0] : undefined;
}

// Standalone badge artwork stays legible even in monochrome.
const props = {
  host: 'M11 5.35h6v2.7h-3l-1.7 1.15V8.05H11z',
  product: 'M14 4.6l3 2.2-3 2.2-3-2.2zM14 6.8h.01',
  design: 'M10.9 8.45l1.05-2.7 3.55-1.35 1.1 1.1-2.05 3z',
  engineering: 'M12.1 5.4l-1.45 1.5 1.45 1.5m3.8-3 1.45 1.5-1.45 1.5',
  community: 'M10.8 6.95q0-1.5 1.6-1.5.8 0 1.6.8.8-.8 1.6-.8 1.6 0 1.6 1.5 0 1.3-3.2 2.1-3.2-.8-3.2-2.1z',
  growth: 'M10.7 8.5l2.5-2 1.3.65 2.65-2.2m-2.05 0h2.05V7',
  risk: 'M12.7 8.5L10.8 5.65l3.2-1 3.2 1-1.9 2.85-1.3.9z',
  verification: 'M11.1 6.9l1.65 1.65 3.65-3.2',
} satisfies Record<LopProfession, string>;

const faces = {
  host: ['M8.7 11.9q1.45-1.8 2.9 0m5 0q1.35-1.8 2.7 0', 'M8.6 12q1.45-2.75 2.9 0m5 0q1.45-2.75 2.9 0', 'M12.45 14.5q1.55 2.65 3.1 0z', 'M12.2 14.4q1.8 3.05 3.6 0'],
  product: ['M10.15 11.1h.01m8.15.4h.01', 'M9.9 11.6h.01m6.8.45q1.55-2.2 3.1 0', 'M13 15.55q1.3-.75 2.6 0', 'M12.7 15.25q1.65 1.15 3.25-.65'],
  design: ['M8.55 11.5q1.4-1.1 2.85.2m6.6-.8h.01', 'M8.55 12q1.5-2.5 3 0m6.45-.6h.01', 'M12.9 14.65l1.25 1.05 1.25-.7', 'M12.4 14.7q1.6 1.8 3.2 0'],
  engineering: ['M10.35 12.05h.01m7.3 0h.01', 'M9.7 11.65h.01m8.6 0h.01', 'M12.85 15.6h2.3', 'M12.6 15l1.3 1 1.65-1.05'],
  community: ['M8.45 11.85q1.5-2.15 3.05 0m4.9 0q1.5-2.15 3.05 0', 'M8.3 12.1q1.72-2.15 3.44 0m4.52 0q1.72-2.15 3.44 0', 'M12.35 14.8q1.65 1.95 3.3 0', 'M12 14.3q2 .85 4 0-2 3.7-4 0Z'],
  growth: ['M10.7 11.55h.01m7.65-.95h.01', 'M9.05 11.85q1.25-2.35 2.5-.7m5.35-.1q1.25-2.35 2.5-.7', 'M12.45 15.25q1.8 1.05 3.3-1.25', 'M12.3 15q2 .9 3.55-1.45'],
  risk: ['M8.75 11.85h2.65m6.85-.6h.01', 'M9.95 11.6h.01m6.8.25h2.45', 'M12.8 15.6q1.12-1.25 2.65-.6', 'M12.75 15.28q1.68 1.04 2.95-.28'],
  verification: ['M8.7 11.9h2.35m5.95-.1h2.35', 'M9.65 11.7h.01m8.7 0h.01', 'M13.05 14.85h1.9', 'M12.15 14.6l1.35 1.45 2-1.85'],
} satisfies Record<LopProfession, [string, string, string, string]>;

export function lopProfessionalFace(role: LopProfession | undefined, mood: LopMood) {
  if (!role) return undefined;
  if (mood !== 'completed' && mood !== 'running' && mood !== 'reviewing') return undefined;
  const [workingEyes, returnedEyes, workingMouth, returnedMouth] = faces[role];
  return mood === 'completed' ? { eyes: returnedEyes, mouth: returnedMouth } : { eyes: workingEyes, mouth: workingMouth };
}

export function LopProfessionalBadge({ role }: { role: LopProfession }) {
  return <svg className="meeting-lop-profession-badge" data-lop-profession={role} viewBox="8.3 2.5 11.4 9.2"
    aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
    <path className="lop-role-prop" strokeWidth="1.18" d={props[role]} />
  </svg>;
}
