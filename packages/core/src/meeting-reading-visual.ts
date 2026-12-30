/** Presentation only. Never use a chart, note, or example as a run authorization. */
export interface ChairReceiptNote {
  suggestion: string;
  reason?: string;
  question?: string;
}
export interface MeetingReadingVisual {
  version: 1;
  origin: 'chair' | 'spec';
  overview: string;
  /** Optional read-only delivery and dependency view from the corresponding published plan. */
  work?: import('./plan-work-map.js').PlanWorkMap;
  enterprise?: import('./enterprise-reading.js').EnterpriseReading;
  decisions: Array<{ topic: string; detail: string; status: 'planned' | 'excluded' | 'confirmed' | 'pending' | 'verify' }>;
  /** Common software abbreviations actually present in this view; explanations are definitions, not promises. */
  terms?: Array<{abbr:string; meaning:string}>;
  /** Extra scope/decision rows available in the full source, beyond the customer overview's cap. */
  moreDecisions?: number;
  /** Sequence belongs to a single, explicitly ordered user journey. Unrelated scenarios have no edges. */
  flow: { kind: 'sequence' | 'scenarios'; items: Array<{ title: string; detail?: string }> };
  milestones: Array<{ label: string; outcome: string; conditional: boolean }>;
  /** Items promised in the chair's brief or named deliverables in the source plan, not delivered files. */
  deliverables?: string[];
  /** Planned acceptance examples, not screenshots, completed features or measured results. */
  examples: Array<{ title: string; action: string; result: string; conditional?: boolean }>;
}
