import type { MeetingSpeaker } from './MeetingFlow';

// Survives soft navigation (meeting → plan → meeting) in this window only.
// Never write private drafts, message bodies, or reading history to disk.
type Composer = { text: string; sending: boolean; error: string };
type Place = { top: number; seen: number; limit: number; anchor?: string; offset?: number };
type Bookmark = { speaker: MeetingSpeaker | null; history?: Place };
type Session = { composer: Composer; bookmark: Bookmark };
const empty: Composer = { text: '', sending: false, error: '' };
const sessions = new Map<string, Session>();
const listeners = new Set<() => void>();
function room(id: string): Session {
  const last = sessions.get(id) ?? { composer: empty, bookmark: { speaker: null } };
  sessions.delete(id); sessions.set(id, last);
  if (sessions.size > 16) {
    const oldest = [...sessions].find(([key, v]) => key !== id && !v.composer.sending && !v.composer.text);
    if (oldest) sessions.delete(oldest[0]);
  }
  return last;
}
function update(id: string, next: Composer) {
  room(id).composer = next; listeners.forEach(f => f());
}
export function subscribeComposer(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; }
export function readComposer(id: string) { return sessions.get(id)?.composer ?? empty; }
export function editDraft(id: string, text: string) { update(id, { ...readComposer(id), text }); }
export function beginNote(id: string, text: string) {
  const current = readComposer(id);
  if (!text.trim() || current.sending) return false;
  update(id, { ...current, sending: true, error: '' }); return true;
}
export function finishNote(id: string, submitted: string, error = '') {
  const current = readComposer(id);
  update(id, { text: !error && current.text === submitted ? '' : current.text, sending: false, error });
}
export function readBookmark(id: string) { return sessions.get(id)?.bookmark; }
export function bookmark(id: string, speaker: MeetingSpeaker | null, history?: Place) { room(id).bookmark = { speaker, history }; }
