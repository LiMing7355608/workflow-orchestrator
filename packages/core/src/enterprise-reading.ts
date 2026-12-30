/** The enterprise edition is a read-only projection; it is not a contract or a run input. */
export interface EnterpriseTask {
  id: string;
  objective: string;
  activities: string[];
  acceptance: Array<{action:string;expected:string}>;
  omittedActivities: number;
  omittedChecks: number;
}
export interface EnterpriseIssue {
  id: string; title: string; question: string;
  status: 'pending' | 'verify' | 'confirmed' | 'planned';
  consequence: 'blocking' | 'material' | 'minor';
  response?: string;
  taskIds: string[];
}
export interface EnterpriseReading {
  /** Optional chair-authored module index; all references point into the safe reading projection. */
  outline?: import('./enterprise-outline.js').EnterpriseModule[];
  context: string; scope: string[]; excluded: string[];
  scenarios: string[]; experience: string[]; architecture: string[]; rollout: string[];
  taskDetails: EnterpriseTask[];
  issues: EnterpriseIssue[];
  omitted: number;
}
