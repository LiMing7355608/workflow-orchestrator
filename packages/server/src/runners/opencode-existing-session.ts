import {execFile} from 'node:child_process';
import {realpath} from 'node:fs/promises';
import {normalize} from 'node:path';

type Expected = { id: string; cwd: string; model?: string };
type Meta = {id?: unknown; model?: {providerID?: unknown; id?: unknown}; location?: {directory?: unknown}; outcome?: unknown; time?: {archived?: unknown; busy?: unknown; idle?: unknown}};
const directoryKey = (s: string) => process.platform === 'win32' ? normalize(s).toLowerCase() : normalize(s);
// OpenCode 2.4.x 'run --session' can CREATE the supplied ID when missing. Never test
// existence with that command. session.get is a read-only metadata endpoint (no transcript).
export async function matchesOpenCodeSession(raw: string, expected: Expected, activeSince?: number): Promise<boolean> {
  try {
    const info = (JSON.parse(raw) as {data?:Meta})?.data;
    if (!info || info.id !== expected.id || info.time?.archived || typeof info.location?.directory !== 'string') return false;
    // A different client may already be continuing this exact session. A newer busy marker
    // is not permission to enqueue a second prompt over its unsaved work. Older idle-only
    // versions keep the original exact-id, directory and model checks.
    const busy = info.time?.busy, idle = info.time?.idle;
    if (activeSince !== undefined) {
      if (typeof busy !== 'number' || !Number.isSafeInteger(busy) || busy < activeSince || busy > Date.now() ||
          (idle != null && (typeof idle !== 'number' || !Number.isSafeInteger(idle) || idle >= busy))) return false;
    } else if (typeof busy === 'number' && (!Number.isSafeInteger(busy) || typeof idle !== 'number' || !Number.isSafeInteger(idle) || busy > idle)) return false;
    const [actual,cwd] = await Promise.all([realpath(info.location.directory),realpath(expected.cwd)]);
    return directoryKey(actual) === directoryKey(cwd) && (!expected.model ||
      (info.model?.providerID + '/' + info.model?.id) === expected.model.split('#')[0]);
  } catch { return false; }
}
export async function existingOpenCodeSession(command: string, prefix: readonly string[], expected: Expected,
  env: NodeJS.ProcessEnv, signal?: AbortSignal, completedSince?: number, activeSince?: number): Promise<boolean> {
  if (!/^ses_[a-zA-Z0-9_-]{1,230}$/.test(expected.id) || signal?.aborted) return false;
  const raw = await new Promise<string>(resolve => execFile(command,[...prefix,'api','session.get','--param','sessionID='+expected.id],
    {cwd:expected.cwd,env,windowsHide:true,signal,encoding:'utf8',timeout:12_000,maxBuffer:128*1024},
    (error,out) => resolve(error ? '' : out)));
  return !signal?.aborted && await matchesOpenCodeSession(raw, expected, activeSince) &&
    (completedSince === undefined || confirmsCompletedOpenCodeTurn(raw, completedSince));
}

/** session.get is metadata only. An old idle on a resumed/busy conversation is not this turn. */
export function confirmsCompletedOpenCodeTurn(raw: string, since: number): boolean {
  try {
    const info = (JSON.parse(raw) as {data?: Meta}).data;
    const idle = info?.time?.idle, busy = info?.time?.busy;
    return info?.outcome === 'succeeded' && Number.isSafeInteger(since) && typeof idle === 'number' && Number.isSafeInteger(idle) &&
      idle >= since && idle <= Date.now() && (busy === undefined || busy === null ||
        typeof busy === 'number' && Number.isSafeInteger(busy) && busy >= since && idle >= busy);
  } catch { return false; }
}
