import { describe,expect,it } from 'vitest';
import { createHash } from 'node:crypto';
import { reportDigest } from '../../server/src/meeting-human-brief';
import { documentReportHash,documentRunLink,hasReaderPin,matchingHumanBrief,matchesReaderPin,meetingRunPin } from '../src/lib/document-handoff';
import { headingBranches,branchPath } from '../src/lib/document-outline';
import type { MeetingView } from '../src/types/operations';

const hash='a'.repeat(64);
const r={id:'m-a',status:'complete',round:4,revision:2,updatedAt:'2026-01-01T00:00:00.000Z',report:'technical v4',reportOutcome:'converged',runHandoff:'confirmed',
  focused:{phase:'delivered',number:4,outcome:'converged',plan:{summary:'valid',tasks:[]}},
  humanBrief:{version:1,meetingId:'m-a',revision:2,round:4,mode:'chair',reportSha256:hash,markdown:'human v4'}} as unknown as MeetingView;
const params=()=>new URL(documentRunLink(meetingRunPin(r,hash)!), 'https://localhost').searchParams;
describe('reader keeps an immutable meeting source at handoff',()=>{
 it('constructs a pinned ordinary intake, never an execution endpoint',()=>{const p=params();expect(hasReaderPin(p)).toBe(true);expect(matchesReaderPin(p,r,hash)).toBe(true);expect(documentRunLink(meetingRunPin(r,hash)!)).toMatch(/^\/new\?/);});
 it('blocks duplicate or mixed source params and misses/changes to the pin',()=>{
  for(const k of ['docAt','docRevision','docRound','docMode','docHash','meeting']){let p=params();p.append(k,p.get(k)!);expect(matchesReaderPin(p,r,hash)).toBe(false);p=params();p.delete(k);expect(matchesReaderPin(p,r,hash)).toBe(false);}
  expect(matchesReaderPin(params(),r,'b'.repeat(64))).toBe(false);
  for(const k of ['spec','template','project']){const p=params();p.set(k,'other');expect(matchesReaderPin(p,r,hash)).toBe(false);}
  for(const x of [{id:'m-b'},{revision:3},{updatedAt:'2026-02-01T00:00:00Z'},{focused:{...r.focused,number:5}},{runHandoff:'trial'}])expect(matchesReaderPin(params(),{...r,...x} as MeetingView,hash)).toBe(false);
 });
 it('disambiguates trial and rejects stale, incomplete, unverified or cross-source documents',()=>{
  for(const x of [{runHandoff:undefined},{reportStale:true},{status:'running'},{report:''},{needsAdjudication:true},{focused:undefined},{id:'../wrong'}])expect(meetingRunPin({...r,...x} as MeetingView,hash)).toBeUndefined();
  expect(meetingRunPin({...r,runHandoff:'trial',needsAdjudication:true,reportOutcome:'unresolved'},hash)?.mode).toBe('trial');
  expect(hasReaderPin(new URLSearchParams('meeting=m-a'))).toBe(false);
 });
 it('labels only a matching source as a brief; legacy and wrong revisions cannot impersonate the chair',()=>{
  expect(matchingHumanBrief(r,hash)?.markdown).toBe('human v4');expect(matchingHumanBrief({...r,humanBrief:undefined},hash)).toBeUndefined();
  for(const x of [{reportSha256:'b'.repeat(64)},{meetingId:'other'},{revision:7},{round:3},{mode:'other'},{version:2},{markdown:' '}])expect(matchingHumanBrief({...r,humanBrief:{...r.humanBrief!,...x}} as MeetingView,hash)).toBeUndefined();
 });
});
it('nests repeated titles by heading levels including skipped levels and multi-root Markdown',()=>{
 const {roots,flat}=headingBranches([1,2,4,3,2,1,3,4]);expect(roots.map(n=>n.index)).toEqual([0,5]);expect(flat[1]!.children.map(n=>n.index)).toEqual([2,3]);expect(branchPath(flat,7)).toEqual([5,6,7]);expect(branchPath(flat,60)).toEqual([]);
});

it('hashes exact UTF-8 report downloads consistently in server and renderer',async()=>{
  for(const txt of ['中文末尾','中文末尾\n','保留空格  ','多行\r\n末尾\n\n']){
    const expected=createHash('sha256').update(txt.endsWith('\n')?txt:txt+'\n').digest('hex');
    expect(await documentReportHash(txt)).toBe(expected);expect(reportDigest(txt)).toBe(expected);
  }
});
