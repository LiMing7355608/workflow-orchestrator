export interface MeetingTrace {
  runId: string;
  mode?: 'formal' | 'trial' | 'early' | 'interview';
  unavailable: boolean;
  meetings: MeetingTraceSource[];
}

export interface MeetingTraceSource {
  meetingId: string;
  title: string;
  round: number;
  checkedAt: string;
  current: 'same' | 'changed' | 'unknown';
  issues: { id: string; title: string; open: boolean }[];
  tasks: {
    id: string;
    title: string;
    owner: string;
    state: 'ready' | 'conditional';
    issueIds: string[];
    acceptance: { procedure: string; expected: string }[];
    artifacts: string[];
    links: {
      nodeId: string;
      path: string;
      evidence?: { status: 'passed' | 'failed'; commit: string; revision: string };
    }[];
  }[];
}

export async function fetchMeetingTrace(runId: string, signal?: AbortSignal): Promise<MeetingTrace | null> {
  try {
    const response = await fetch('/api/runs/' + encodeURIComponent(runId) + '/meeting-trace', {
      signal, cache: 'no-store', headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    const value = await response.json() as MeetingTrace | undefined;
    return value?.runId === runId && typeof value.unavailable === 'boolean' && Array.isArray(value.meetings) ? value : null;
  } catch {
    return null;
  }
}
