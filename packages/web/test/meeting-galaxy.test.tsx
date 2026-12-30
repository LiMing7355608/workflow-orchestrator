import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildGalaxyLayout, galaxyPath, memberLinks, memberConnection, spokeIntersects, rectsOverlap, galaxyPageSize } from '../src/components/meetings/meeting-galaxy-layout';
import { MeetingGalaxy, type GalaxyPerson } from '../src/components/meetings/MeetingGalaxy';
import type { RelayJob } from '../src/components/monitor/relay-model';
import { meetingCallState, meetingCallLabel, uncertainMeetingCall } from '../src/components/meetings/MeetingFlow';
import type { AgentInterval } from '../src/types/operations';
import { archiveComplete, archiveFileLabel, archivePresentation } from '../src/components/meetings/meeting-archive-view';
import type { MeetingArchiveView } from '../../core/src/meeting-archive';
const member=(id:string):GalaxyPerson=>({id,role:'成员 '+id,agentId:'opencode',client:'OpenCode',model:'opencode-go/gpt-6-luna',state:'pending',label:'待命',open:()=>{}});
const job=(id:string,state:RelayJob['state'],evidence:RelayJob['evidence']):RelayJob=>({id,title:id,owner:'m1',state,label:state,evidence,onOpen:()=>{}});
describe('actual roundtable seats and evidence',()=>{
  it.each([640,700,884,885,960,1280])('separates every real visible seat at width %i',width=>{
    for(let count=0;count<=6;count++){
      const l=buildGalaxyLayout(width,Array.from({length:count},(_,i)=>86+i*12),195,168);
      expect(l.mode).toBe('orbit');
      const all=[l.hub,...l.seats,...(l.archive?[l.archive]:[])];
      for(const [i,r] of all.entries()){
        expect(r.x-r.w/2>=0&&r.x+r.w/2<=width).toBe(true);
        expect(r.y-r.h/2>=0&&r.y+r.h/2<=l.height).toBe(true);
        for(const t of all.slice(i+1))expect(rectsOverlap(r,t,5)).toBe(false);
      }
      expect(l.seats).toHaveLength(count); for(const [i,seat] of all.slice(1).entries())for(const [j,other] of all.slice(1).entries())if(i!==j)expect(spokeIntersects(l.hub,seat,other)).toBe(false);
      if(l.archive)expect(l.sideArchive).toBe(true);
    }
  });
  it('uses explicit six-seat pages and a readable narrow fallback',()=>{
    expect(galaxyPageSize).toBe(6);
    expect(buildGalaxyLayout(390,[100,100,100]).mode).toBe('list');
    expect(buildGalaxyLayout(1280,new Array(12).fill(100)).mode).toBe('list');
  });
  it('renders separate, reverse directed paths for dispatch and reply',()=>{
    const l=buildGalaxyLayout(980,[110,110,110]);
    const out=galaxyPath(l.hub,l.seats[1]!,'dispatch'),back=galaxyPath(l.hub,l.seats[1]!,'return');
    expect(out).not.toEqual(back);
    expect(out).toMatch(/^M[\d. -]+ L[\d. -]+$/);expect(back).toMatch(/^M[\d. -]+ L[\d. -]+$/);
  });
  it('never animates queued or skipped work and keeps receipt kinds exact',()=>{
    const pending=job('queued','waiting',{sent:false});
    const actual=job('started','running',{sent:true});
    const progress=job('progress','running',{sent:true,returned:'progress'});
    const old=job('old','completed',{sent:true,returned:'result',at:'1'});
    const fail=job('failure','failed',{sent:true,returned:'failure',at:'2'});
    expect(memberLinks([pending])).toEqual([]);
    expect(memberLinks([actual,progress]).map(x=>[x.id,x.direction,x.active])).toEqual([['started','dispatch',true],['progress','dispatch',true],['progress','return',true]]);
    expect(memberLinks([pending,old,fail],pending).map(x=>[x.id,x.direction,x.active])).toEqual([['failure','dispatch',false],['failure','return',false]]);
    expect(memberLinks([progress],undefined,false).every(x=>!x.active)).toBe(true);
  });
  it('has one real host, one archive and one unique person, not duplicate windows',()=>{
    const html=renderToStaticMarkup(<MeetingGalaxy members={[member('m1'),member('m2')]} hub={member('host')} jobs={[]} title="真实会议标题" agenda="不应直接展示的议题正文" live={false} archive={{state:'waiting',animate:false,content:<button>方案</button>}}/>);
    expect(html.match(/class="galaxy-member"/g)).toHaveLength(2);
    expect(html.match(/class="galaxy-hub"/g)).toHaveLength(1);
    expect(html.match(/class="galaxy-archive"/g)).toHaveLength(1);
    expect(html).not.toContain('relay-contact');
    expect(html).not.toContain('relay-queue');
    expect(html).toContain('真实会议标题');
    expect(html).not.toContain('不应直接展示的议题正文');
    expect(html).not.toContain('galaxy-inspector');
    expect(html).not.toContain('galaxy-follow');
    expect(html).not.toContain('归档星球');
    expect(html.match(/model-mark-watermark/g)).toHaveLength(3);
    expect(html.match(/data-member-role="host"/g)).toHaveLength(1);
    expect(html.match(/data-member-role="general"/g)).toHaveLength(2);
    expect(memberConnection([job('q','waiting',{sent:false})])).toMatchObject({kind:'idle',active:false,id:undefined});
    expect(memberConnection([job('a','running',{sent:true,returned:'progress'})])).toMatchObject({id:'a',direction:'return',kind:'progress',active:true});
  });
});

it('a stale or contradictory running receipt is explicitly uncertain, never active or a fabricated result',()=>{
  const call={id:'c',runId:'meeting',runTitle:'x',agentId:'opencode',agentLabel:'OpenCode',role:'meeting',title:'x',description:'',startedAt:'2026-12-27T12:00:00Z',status:'running'} as AgentInterval;
  expect(meetingCallState(call)).toBe('running');
  for(const [row,stale] of [[{...call,finishedAt:'2026-12-27T12:00:02Z'},false],[call,true]] as const){
    expect(uncertainMeetingCall(row,stale)).toBe(true);
    expect(meetingCallState(row,stale)).toBe('waiting');
    expect(meetingCallLabel(row,stale)).toBe('状态待同步');
  }
  expect(meetingCallLabel({...call,status:'completed'},true)).toBe('已返回');
});
const verifiedArchive:MeetingArchiveView={
 status:'ready',publication:{revision:1,round:2,outcome:'formal',reportSha256:'a'.repeat(64),publishedAt:'2026-12-27T13:00:00Z'},directory:'fixture',
 files:([{kind:'plan',name:'project-plan.html'},{kind:'review',name:'review-report.html'},{kind:'spec',name:'solution.md'},{kind:'handoff',name:'handoff.json'}] as const).map(f=>({...f,state:'saved'})),
};
it('does not infer disk publication from in-memory meeting report completion',()=>{
 expect(archivePresentation(null,false,false,true)).toMatchObject({state:'partial',label:'保存状态未核实'});
 expect(archivePresentation({status:'pending',files:[]},false,false,true)).toMatchObject({state:'partial',label:'尚未发布本地'});
 expect(archivePresentation(verifiedArchive,true,false,true)).toMatchObject({state:'waiting',label:'核验本地归档中'});
 expect(archivePresentation(verifiedArchive,false,false,true,true)).toMatchObject({state:'partial',label:'保存状态待同步'});
 expect(archivePresentation(verifiedArchive,false,true,true)).toMatchObject({state:'archiving',animate:true});
});
it('requires exactly one saved receipt per file and preserves official/conditional/protected distinctions',()=>{
 expect(archiveComplete(verifiedArchive)).toBe(true);
 expect(archivePresentation(verifiedArchive,false,false,true)).toMatchObject({state:'archived',label:'已保存本地'});
 expect(archivePresentation({...verifiedArchive,status:'conditional',publication:{...verifiedArchive.publication!,outcome:'conditional'}},false,false,true)).toMatchObject({state:'partial',label:'有条件版已保存'});
 expect(archivePresentation({...verifiedArchive,status:'protected'},false,false,true)).toMatchObject({state:'partial',label:'正式旧版已保留'});
 for(const v of [{...verifiedArchive,files:verifiedArchive.files.slice(0,3)},{...verifiedArchive,files:[...verifiedArchive.files,verifiedArchive.files[0]!]},{...verifiedArchive,files:verifiedArchive.files.map(f=>({...f,state:'missing' as const}))},{...verifiedArchive,directory:undefined},{...verifiedArchive,status:'error' as const}]){
   expect(archiveComplete(v)).toBe(false);expect(archivePresentation(v,false,false,true).state).toBe('partial');
 }
 expect(archiveFileLabel({...verifiedArchive,status:'protected'},'plan',false,false)).toBe('上版已保存');
 expect(archiveFileLabel(null,'review',false,false)).toBe('未核实保存');
});
