import { publishedMeetingReport } from '../../../core/src/meeting-report-bytes';
import type { MeetingView } from '../types/operations';

export type MeetingRunPin = { id: string; revision: number; round: number; at: string; hash: string; mode: 'confirmed' | 'trial' };
const safeId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const pinFields = ['docRevision','docRound','docAt','docMode','docHash'] as const;

/** Same canonical bytes as the service's published report digest. If a browser cannot
 * verify the snapshot the document stays readable, but this entry cannot start a run. */
export async function documentReportHash(text?:string):Promise<string|undefined> {
  if (!text?.trim() || !globalThis.crypto?.subtle) return;
  try {
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(publishedMeetingReport(text)));
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
  } catch { return; }
}

// A reader may identify an already authorized handoff, never create one.
export function meetingRunPin(room: MeetingView, hash?:string): MeetingRunPin | undefined {
  const mode = room.runHandoff, round = room.focused?.number;
  if (!hash || !/^[a-f0-9]{64}$/.test(hash) || !safeId.test(room.id) || room.status !== 'complete' || room.reportStale || !room.report?.trim()
      || !room.focused?.plan || room.focused.phase !== 'delivered' || !Number.isSafeInteger(round) || round! <= 0
      || !Number.isSafeInteger(room.revision) || room.revision < 0 || !Number.isFinite(Date.parse(room.updatedAt))
      || !mode || mode !== 'confirmed' && mode !== 'trial'
      || mode === 'confirmed' && (room.needsAdjudication || room.reportOutcome !== 'converged' || room.focused.outcome !== 'converged')) return;
  return { id: room.id, revision: room.revision, round: round!, at: room.updatedAt, hash, mode };
}
export function documentRunLink(pin: MeetingRunPin) {
  return '/new?' + new URLSearchParams({meeting:pin.id,docRevision:String(pin.revision),docRound:String(pin.round),docAt:pin.at,docMode:pin.mode,docHash:pin.hash});
}
export function hasReaderPin(params: URLSearchParams) { return pinFields.some(k => params.has(k)); }
export function validReaderQuery(p:URLSearchParams) {
  const count=[...pinFields,'meeting'].every(k=>p.getAll(k).length===1);
  return count && !['template','spec','project'].some(k=>p.has(k)) && safeId.test(p.get('meeting')!)
    && /^(0|[1-9]\d*)$/.test(p.get('docRevision')!) && /^[1-9]\d*$/.test(p.get('docRound')!)
    && ['trial','confirmed'].includes(p.get('docMode')!) && Number.isFinite(Date.parse(p.get('docAt')!))
    && /^[a-f0-9]{64}$/.test(p.get('docHash')!);
}
// Links from other existing entry points stay unchanged. A partially invalid reader link
// fails closed rather than being silently loaded as an unversioned meeting.
export function matchesReaderPin(params: URLSearchParams, room: MeetingView, hash?:string): boolean {
  if (!hasReaderPin(params)) return true;
  const pin=meetingRunPin(room,hash);
  return Boolean(pin && validReaderQuery(params)
    && params.get('meeting')===pin.id && params.get('docRevision')===String(pin.revision)
    && params.get('docRound')===String(pin.round) && params.get('docAt')===pin.at && params.get('docMode')===pin.mode && params.get('docHash')===pin.hash);
}
export function matchingHumanBrief(room: MeetingView, hash?:string) {
  const brief=room.humanBrief;
  if (!brief || !hash || brief.reportSha256!==hash || room.reportStale || brief.version!==1 || brief.meetingId!==room.id
      || brief.revision!==room.revision || brief.round!==room.focused?.number
      || (brief.mode!=='chair' && brief.mode!=='derived') || typeof brief.markdown!=='string' || !brief.markdown.trim()) return;
  return brief;
}
