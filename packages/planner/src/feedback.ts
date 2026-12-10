import type { DagIssue } from './validate.js';

/** Keep an audit trail, but never ask the model to fix a past attempt's resolved error. */
export class PlanFeedback {
  readonly history: DagIssue[] = [];
  private readonly seen = new Set<string>();
  current: DagIssue[] = [];
  draft = '';

  reject(issues: DagIssue[], draft?: unknown): void {
    this.current = issues.slice(0, 8);
    // Include only a complete prior draft; a truncated JSON object makes a bad baseline.
    const json = draft === undefined ? '' : JSON.stringify(draft);
    this.draft = json.length <= 12_000 ? json : '';
    for (const issue of issues) {
      const key = JSON.stringify([issue.kind, [...issue.nodeIds].sort(), issue.message]);
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      this.history.push(issue);
    }
  }
}

export function schemaFeedback(errors: readonly { path: (string | number)[]; message: string }[]): DagIssue[] {
  return errors.slice(0, 8).map(({ path, message }) => ({
    kind: 'schema-invalid', message: (path.join('.') || '(root)') + ': ' + message, nodeIds: [],
  }));
}
