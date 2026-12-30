/** Product generations are recorded by the service. Never infer them from a title,
 * delivery revision UUID, spec version, or the order of the list. */
export interface RunVersionIdentity {
  id?: string;
  runId?: string;
  generation?: number;
  parentRunId?: string;
  parentRunTitle?: string;
  iteration?: { generation: number; parentRunId: string; baseCommit: string };
}
const generationValid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const safeId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value);

export function runGeneration(run: RunVersionIdentity): number | undefined {
  const { generation, iteration } = run;
  if (generation !== undefined && !generationValid(generation)) return;
  if (iteration !== undefined && (!generationValid(iteration.generation) || iteration.generation < 2 ||
      !safeId(iteration.parentRunId) || iteration.parentRunId === (run.id ?? run.runId))) return;
  if (generation !== undefined && iteration && generation !== iteration.generation) return;
  return generation ?? iteration?.generation;
}
export function runVersion(run: RunVersionIdentity) {
  const n = runGeneration(run);
  return n ? 'V' + n : '';
}
export function previousRun(run: RunVersionIdentity): { id:string; version:string; title?:string } | undefined {
  const n = runGeneration(run), id = run.parentRunId ?? run.iteration?.parentRunId;
  if (!n || n < 2 || !safeId(id) || id === (run.id ?? run.runId) ||
      (run.parentRunId && run.iteration && run.parentRunId !== run.iteration.parentRunId)) return;
  return { id, version: 'V' + (n - 1), ...(run.parentRunTitle?.trim() && {title:run.parentRunTitle.trim()}) };
}
export function runDisplayTitle(run: RunVersionIdentity & { title: string }) {
  const version = runVersion(run);
  return version ? version + ' · ' + run.title : run.title;
}
