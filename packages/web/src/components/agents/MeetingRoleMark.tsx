import './meeting-role-palette.css';
import { Boxes, ClipboardCheck, CodeXml, Layers3, Map, MessagesSquare, PenTool, ServerCog, ShieldCheck, TrendingUp, Waypoints, type LucideIcon } from 'lucide-react';

export type MeetingRoleKind = 'host' | 'product' | 'design' | 'engineering' | 'architecture' | 'operations' | 'community' | 'growth' | 'risk' | 'verification';

const jobNames: [MeetingRoleKind, RegExp][] = [
  ['host', /^(?:主持人?|会议主持|facilitator|moderator|host|pm|项目经理|编排器)$/iu],
  ['risk', /风险|反方|合规|安全审查|\b(?:risk|compliance|critic|red team)\b/iu],
  ['verification', /验收|测试|质量保证|质检|评审|审查|\b(?:qa|test(?:er|ing)?|review(?:er)?)\b/iu],
  ['community', /社区|内容生态|用户运营|\b(?:community|content|editor)\b/iu],
  ['growth', /商业化|增长|营销|数据分析|\b(?:growth|marketing|monetization|analyst)\b/iu],
  ['design', /交互设计|体验设计|视觉设计|设计师|界面设计|^设计$|\b(?:ux|ui|design(?:er)?)\b/iu],
  ['architecture', /架构|\b(?:architect(?:ure)?|solutions architect)\b/iu],
  ['operations', /运维|\b(?:devops|sre|operations|site reliability)\b/iu],
  ['engineering', /客户端|技术|开发|工程师|实现|\b(?:engineer(?:ing)?|developer|frontend|backend)\b/iu],
  ['product', /产品|策略|策划|规划|\b(?:product|strateg(?:y|ist)|planner)\b/iu],
];

/** Only the member's role title, not model, provider, roster order, or prompt content. */
export function meetingRoleKind(name: string, isHost: boolean): MeetingRoleKind | undefined {
  if (isHost) return 'host';
  const title = name.normalize('NFKC').trim();
  if (/^(?:测试工程师|QA Engineer|Test Engineer|Quality Engineer)$/iu.test(title)) return 'verification';
  const matches = jobNames.filter(([, pattern]) => pattern.test(title)).map(([job]) => job);
  // Explicit specialist combinations: risk review and desktop interaction design.
  if (matches.includes('risk') && matches.every(job => job === 'risk' || job === 'verification')) return 'risk';
  if (matches.includes('design') && matches.every(job => job === 'design' || job === 'engineering')) return 'design';
  // An operations engineer and a deployment architect are not interchangeable roles.
  for (const specialist of ['architecture', 'operations'] as const) {
    if (matches.includes(specialist) && matches.every(job => job === specialist || job === 'engineering')) return specialist;
  }
  return matches.length === 1 ? matches[0] : undefined;
}

const glyphs = {
  host: Waypoints, product: Map, design: PenTool, engineering: CodeXml,
  architecture: Boxes, operations: ServerCog, community: MessagesSquare, growth: TrendingUp, risk: ShieldCheck, verification: ClipboardCheck,
} satisfies Record<MeetingRoleKind, LucideIcon>;

/** Static role cue; the adjacent title identifies it and a separate receipt reports activity. */
export function MeetingRoleMark({ role }: { role?: MeetingRoleKind }) {
  const Icon = role ? glyphs[role] : Layers3;
  return <span className="meeting-role-mark" data-member-role={role ?? 'general'} aria-hidden="true">
    <Icon className="meeting-role-icon" size={18} strokeWidth={1.7} focusable="false" />
  </span>;
}
