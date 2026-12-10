import { createHash } from 'node:crypto';
import manifest from './skills/requirements-interview.json' with { type: 'json' };

// Only the bundled first-party document is imported. No workspace paths, downloads or scripts.
const instructions = manifest.instructions.join('\n');
const digest = createHash('sha256').update(instructions, 'utf8').digest('hex');
export const interviewSkill = Object.freeze({
  id: manifest.id, version: manifest.version, stage: manifest.stage,
  instructions, sha256: digest,
});
export interface InterviewSkillReceipt {
  id: string; version: string; stage: string; sha256: string; revision: number;
  mode: 'bundled-instructions'; dispatchedAt: string; dispatchCount: number;
  nativeSkillToolEvents: number;
}
export function makeSkillReceipt(revision: number): InterviewSkillReceipt {
  return { id: interviewSkill.id, version: interviewSkill.version, stage: interviewSkill.stage,
    sha256: digest, revision, mode: 'bundled-instructions', dispatchedAt: new Date().toISOString(),
    dispatchCount: 0, nativeSkillToolEvents: 0 };
}
