export type ProbeObservation = { over: boolean; score: string };
export type ProbeResult = {
  rule: 'snake-browser-wall-v1';
  variant: 'original' | 'intentionally-no-wall-end';
  status: 'passed' | 'failed' | 'unavailable';
  snapshotSha256: string;
  checks: { name: string; expected: ProbeObservation; actual: ProbeObservation; status: 'passed' | 'failed' }[];
};
export function snapshot(root: string): Promise<Map<string,Buffer>>;
export function fingerprint(entries: ReadonlyMap<string,Buffer>): string;
export function runBrowserPair(browser: string, entries: ReadonlyMap<string,Buffer>, withControl?: boolean): Promise<ProbeResult[]>;
