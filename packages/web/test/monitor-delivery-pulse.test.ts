import { describe, expect, it } from 'vitest';
import { deliverySignalEvidence, DeliveryPulseTracker, isDeliverySignalEvent, type DeliverySignalEvidence } from '../src/components/monitor/monitor-delivery-pulse';
import type { BlackboardView } from '../src/types/operations';
import type { WorkflowNode } from '../src/types/workflow';

const evidence = (files: string[] = [], reports: string[] = []): DeliverySignalEvidence => ({files,reports});
const board = (partial: Partial<BlackboardView> = {}):BlackboardView => ({directory:null,hasOutput:false,entries:[],...partial});
const node = (partial: Partial<WorkflowNode>):WorkflowNode => ({id:'task',title:'任务',type:'implement',status:'completed',attempts:1,...partial} as WorkflowNode);
const delivery = (revision: string) => ({revision,fileCount:1,files:[{path:'a.txt',bytes:4}],removed:[]});

describe('observed delivery line pulses', () => {
  it('does not animate history, repeated snapshots, duplicate events or a reappearing receipt', () => {
    const tracker = new DeliveryPulseTracker();
    expect(tracker.observe(evidence(['old'],['r1']),true,0)).toEqual([]);
    tracker.arm(10);
    expect(tracker.observe(evidence(['old'],['r1']),true,20)).toEqual([]);
    expect(tracker.observe(evidence(['old','v2'],['r1']),true,30)).toEqual(['files']);
    tracker.arm(40);
    expect(tracker.observe(evidence(['old','v2'],['r1']),true,50)).toEqual([]);
    expect(tracker.observe(evidence(['old'],['r1']),true,60)).toEqual([]);
    expect(tracker.observe(evidence(['old','v2'],['r1']),true,70)).toEqual([]);
    expect(tracker.observe(evidence(['v2'],['r1','r2']),true,80)).toEqual(['reports']);
  });
  it('keeps actual simultaneous publications distinct, stops on disconnect and never animates a catch-up snapshot', () => {
    const tracker = new DeliveryPulseTracker();
    tracker.observe(evidence(),true,0); tracker.arm(1);
    expect(tracker.observe(evidence(['a'],['r']),true,2)).toEqual(['files','reports']);
    tracker.arm(3);
    expect(tracker.observe(null,false,4)).toEqual([]);
    expect(tracker.observe(evidence(['a','offline'],['r','offline-r']),true,5)).toEqual([]);
    tracker.arm(6);
    expect(tracker.observe(evidence(['a','offline','b'],['r','offline-r']),true,7)).toEqual(['files']);
  });
  it('does not animate a polling change with no observed live event or an expired arm', () => {
    const tracker = new DeliveryPulseTracker();tracker.observe(evidence(),true,0);
    expect(tracker.observe(evidence(['without-live-event']),true,1)).toEqual([]);
    tracker.arm(2);
    expect(tracker.observe(evidence(['too-late']),true,10003)).toEqual([]);
    tracker.arm(10004);
    expect(tracker.observe(evidence(['too-late']),true,10005)).toEqual([]);
  });
  it('deduplicates actual integration manifest and indexed result directory, retains revisions and ignores unproduced work', () => {
    const unproduced=node({id:'pending',status:'running',action:'merge'});
    const produced=node({id:'task1',delivery:delivery('task-v1')});
    const integrated=node({id:'merge',action:'merge',delivery:delivery('commit-v1')});
    const report={id:'report',at:'2026-12-27T00:00:00Z',author:'agent',source:'agent' as const,text:'已确认结果'};
    const observed=deliverySignalEvidence([unproduced,produced,integrated],board({hasOutput:true,outputRevision:'commit-v1',
      resultDirectory:'D:/fixture/result',entries:[report,{...report,id:'human',source:'human'}]}));
    expect(observed.files).toHaveLength(2);expect(observed.reports).toHaveLength(1);
    expect(deliverySignalEvidence([unproduced],board())).toEqual(evidence());
    const tracker=new DeliveryPulseTracker();tracker.observe(deliverySignalEvidence([produced,integrated],board()),true,0);tracker.arm(1);
    expect(tracker.observe(observed,true,2)).toEqual(['reports']);
    tracker.arm(3);
    expect(tracker.observe(deliverySignalEvidence([node({...produced,delivery:delivery('task-v2')}),integrated],board()),true,4)).toEqual(['files']);
  });
  it('arms from this run only, never reconnect checkpoints, unrelated events, or expected node starts',()=>{
    expect(isDeliverySignalEvent({runId:'a',raw:{type:'node.artifact'}},'a')).toBe(true);
    expect(isDeliverySignalEvent({runId:'a',raw:{type:'blackboard.updated'}},'a')).toBe(true);
    expect(isDeliverySignalEvent({runId:'b',raw:{type:'node.artifact'}},'a')).toBe(false);
    expect(isDeliverySignalEvent({runId:'a',reconnected:true,raw:{type:'node.artifact'}},'a')).toBe(false);
    expect(isDeliverySignalEvent({runId:'a',checkpoint:true,raw:{type:'node.artifact'}},'a')).toBe(false);
    expect(isDeliverySignalEvent({runId:'a',raw:{type:'node.started'}},'a')).toBe(false);
  });
});
