import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { wheelPose, wheelEase, wheelSnapDuration, wheelAnchor, wheelScrollForAnchor, wheelSpring, wheelCycleDelta, wheelCycleTarget, wheelCanCycle, wheelCycleIndex } from '../src/components/monitor/FloatingWheels';
import { TaskChainSync, stableRunningIndex } from '../src/components/monitor/TaskChainSync';
import { MonitorAgents } from '../src/components/monitor/MonitorAgents';
import { MonitorCoordinator } from '../src/components/monitor/MonitorCoordinator';
import { buildAgents, type MonitorTask } from '../src/components/monitor/monitor-data';
import type { WorkflowRunDetail } from '../src/types/workflow';

const noop = () => {};
const task = (id: string, agentId: string, state: MonitorTask['state']): MonitorTask => ({
  id, title: '任务 '+id, state, type: '实现', agentId, agentLabel:agentId,
  dependencies:[], statusLabel:state==='running'?'运行中':'待执行',
});

describe('linked monitor reels', () => {
  it('keeps every visible card fully legible, with only a tiny symmetric size difference for live Agents', () => {
    expect(wheelPose(0, 500)).toEqual({scale:1,opacity:1});
    const upper=wheelPose(-250,500), lower=wheelPose(250,500);
    expect(upper.scale).toBeCloseTo(.97); expect(upper.opacity).toBe(1);
    expect(upper).toEqual(lower);
    for(const delta of [12,48,100,175,250]) {
      const a=wheelPose(-delta,500),b=wheelPose(delta,500);
      expect(a).toEqual(b);
      expect(a.scale).toBeGreaterThanOrEqual(.97);
      expect(a.opacity).toBe(1);
      expect(Object.keys(a).sort()).toEqual(['opacity','scale']);
    }
    expect(wheelPose(80,500).scale).toBeGreaterThan(.99);
    expect(wheelPose(160,500).scale).toBeGreaterThan(wheelPose(250,500).scale);
    expect(wheelPose(1e6,500)).toEqual(lower);
    expect(Number.isFinite(wheelPose(0,0).scale)).toBe(true);
  });

  it('glides monotonically toward the actual destination with a bounded ease-out', () => {
    const samples=Array.from({length:11},(_,i)=>wheelEase(i/10));
    expect(samples[0]).toBe(0);expect(samples.at(-1)).toBe(1);
    expect(samples.every((v,i)=>i===0||v>samples[i-1]!)).toBe(true);
    expect(samples[1]).toBeGreaterThan(.1);
    expect(samples[10]!-samples[9]!).toBeLessThan(samples[1]!-samples[0]!);
    expect(wheelEase(-1)).toBe(0);expect(wheelEase(2)).toBe(1);
    expect(wheelSnapDuration(0,0)).toBe(160);
    expect(wheelSnapDuration(100,400)).toBeGreaterThan(160);
    expect(wheelSnapDuration(1e9,1)).toBe(310);
  });

  it('moves the focal point to real finite ends without half-viewport padding',()=>{
    const viewport=600,max=900,first=58,last=1420;
    expect(wheelAnchor(0,viewport,max,first,last)).toBe(first);
    expect(wheelAnchor(max,viewport,max,first,last)).toBe(last);
    expect(wheelAnchor(450,viewport,max,first,last)).toBe(750);
    expect(wheelScrollForAnchor(first,viewport,max,first,last)).toBe(0);
    expect(wheelScrollForAnchor(last,viewport,max,first,last)).toBe(max);
    const cases=[[viewport,max,first,last],[600,30,58,550],[100,500,160,510],[240,0,48,180]];
    for(const [v,m,f,l] of cases){
      const samples=Array.from({length:61},(_,i)=>wheelAnchor(m*i/60,v,m,f,l));
      expect(samples.every((x,i)=>i===0||x>=samples[i-1]!)).toBe(true);
      if(m>0)for(let i=0;i<samples.length;i++){
        expect(wheelScrollForAnchor(samples[i]!,v,m,f,l)).toBeCloseTo(m*i/60,2);
      }
    }
  });
  it('coarse-wheel critically damped motion converges and never overshoots on reversal',()=>{
    let position=0,velocity=0,done=false,steps=0;
    while(!done&&steps++<100){const next=wheelSpring(position,420,velocity,1/60);expect(next.position).toBeGreaterThanOrEqual(position);expect(next.position).toBeLessThanOrEqual(420);({position,velocity,done}=next);}
    expect(done).toBe(true);expect(position).toBe(420);expect(steps).toBeGreaterThan(5);
    velocity=0;done=false;steps=0;
    while(!done&&steps++<100){const next=wheelSpring(position,0,velocity,1/60);expect(next.position).toBeLessThanOrEqual(position);expect(next.position).toBeGreaterThanOrEqual(0);({position,velocity,done}=next);}
    expect(done).toBe(true);expect(position).toBe(0);
  });

  it('keeps the original slot in the task and accessible metadata, not a separate compact-card row',()=>{
    const t={...task('geometry','opencode','running'),modelSlot:'I3',model:'opencode-go/claude-haiku-5-5'};
    const agents=buildAgents([t],[]);
    const common={agents,coordinationCalls:[],now:0,onTask:noop,onCall:noop,onOpen:noop};
    const wheel=renderToStaticMarkup(<MonitorAgents fleetCompact {...common}/>);
    expect(wheel).not.toContain('class="monitor-agent-slots"');
    expect(wheel).toContain('模型槽位：I3');
    expect(wheel).toContain('Claude Haiku 5.5');
    expect(renderToStaticMarkup(<MonitorAgents {...common}/>)).toContain('class="monitor-agent-slots"');
  });
  it('wraps a unique circumference and keeps short or oversized lists finite',()=>{
    expect(wheelCycleDelta(95,100)).toBe(-5);
    expect(wheelCycleDelta(-95,100)).toBe(5);
    expect(wheelCycleTarget(5,95,100)).toBe(105);
    expect(wheelCycleTarget(95,5,100)).toBe(-5);
    expect(wheelCycleTarget(5,395,100)).toBe(405);
    expect(wheelCycleIndex(10,1,11)).toBe(0);
    expect(wheelCycleIndex(0,-1,11)).toBe(10);
    expect(wheelCanCycle(1200,560,110,11)).toBe(true);
    expect(wheelCanCycle(600,560,110,6)).toBe(false);
    expect(wheelCanCycle(1000,560,700,4)).toBe(false);
    expect(wheelCanCycle(300,120,50,2)).toBe(false);
  });
  it('keeps a real running focus stable under parallel starts then advances on completion',()=>{
    const running=[task('a','codex','running'),task('b','opencode','running'),task('c','workbuddy','running')];
    expect(stableRunningIndex(running,'a',new Set(['a','b']))).toBe(0);
    expect(stableRunningIndex(running,'a',new Set(['b']))).toBe(1);
    expect(stableRunningIndex([{...running[0]!,state:'completed'},...running.slice(1)],'a',new Set(['b','c']))).toBe(1);
    expect(stableRunningIndex(running.map(t=>({...t,state:'pending'})),'a',new Set())).toBe(-1);
  });

  it('shows one canonical seat per member/task, all real concurrent ports when collapsed, and no synthetic work', () => {
    const tasks = [task('a','codex','running'),task('b','codex','running'),task('c','opencode','pending'),task('d','workbuddy','pending')];
    const agents = buildAgents(tasks, []);
    const html=renderToStaticMarkup(<TaskChainSync root={React.createRef<HTMLDivElement>()} tasks={tasks} agents={agents} floatingWheel>
      <MonitorAgents fleetCompact confirmedActive={new Set(['a','b'])} agents={agents} coordinationCalls={[]} now={0} onTask={noop} onCall={noop} onOpen={noop}/>
      <MonitorCoordinator run={{title:'验收',nodes:[]} as unknown as WorkflowRunDetail} tasks={tasks} calls={[]} coordinationCalls={[]} onTask={noop} onCall={noop} onDelivery={noop}/>
    </TaskChainSync>);
    expect(html).toContain('data-wheel-list="agent"');
    expect(html).toContain('data-wheel-list="flow"');
    expect(html.match(/data-wheel-seat=/g)).toHaveLength(agents.length+tasks.length);
    const firstCard=html.slice(html.indexOf('class="monitor-agent-card"'),html.indexOf('class="monitor-agent-disclosure"'));
    expect(firstCard).toContain('data-flow-start="task:a"');
    expect(firstCard).toContain('data-flow-start="task:b"');
    expect(firstCard).not.toContain('data-flow-start="task:c"');
    expect(html.match(/data-flow-end="task:[^"]+"/g)).toHaveLength(4);
  });
});
