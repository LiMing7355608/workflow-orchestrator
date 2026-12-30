import { describe, expect, it, vi } from 'vitest';
import { advanceRun, deriveNodeStatus, deriveRunDetail, freezeNodeHandoff, newSupervisorFacts, nodeControlReceipt,
  lastResetOf,nodeControlVersion, planMinimalRework, previewNodeControl, readyNodes, reduce, replay, upstreamGateBlock,
  type AdvanceDeps, type NodeControlCommand, type NodeControlEvent, type NodeFacts, type OrchestratorEvent,
  type ProjectState, type RunFacts, type SupervisorCommandEvent } from '../src/index';
import { parseReviewIssues,parseVerdict,reworkTarget } from '../src/orchestrator';
const at='2026-12-21T01:00:00Z', runId='run', a='a'.repeat(40), b='b'.repeat(40), c='c'.repeat(40);
const n=(id:string,type:NodeFacts['type']='implement',dependsOn:string[]=[],extra:Partial<NodeFacts>={}):NodeFacts=>
  ({id,type,title:id,description:'',dependsOn,files:[],attempts:0,maxAttempts:2,...extra});
const init=(nodes:NodeFacts[],extra:Partial<RunFacts>={}):ProjectState=>replay([{type:'run.created',at,runId,run:{
  id:runId,title:'r',summary:'',goal:'',specVersion:'1',stage:'execute',createdAt:at,frozenAt:at,workspaceRoot:'',
  nodeOrder:nodes.map(v=>v.id),nodes:Object.fromEntries(nodes.map(v=>[v.id,v])),...extra}}]);
const r=(state:ProjectState)=>state.runs[runId]!;
const command=(cmd:NodeControlCommand,v=1,actor:'user'|'pm'='user'):NodeControlEvent=>({
  type:'node.controlled',runId,at,actor,requestId:'r'+v,fingerprint:'fp'+v,expectedGraphVersion:v,command:cmd});
const setStatus=(nodeId:string,status:'completed'|'skipped'|'failed'|'uncompleted',v=1,actor:'user'|'pm'='user')=>
  command({kind:'set_node_status',nodeId,status,reason:'because'},v,actor);
function graph(){
  return [n('A','implement',[],{finishedAt:at,publishedCommit:a}),n('B','implement',[],{finishedAt:at,publishedCommit:b}),
    n('C','implement',['A','B'],{finishedAt:at,publishedCommit:c,handoff:freezeNodeHandoff(n('C'),[{nodeId:'A',commit:a}])}),
    n('D','review',['C'],{finishedAt:at,verdict:'approved',verifiedInputs:[{nodeId:'A',commit:a},{nodeId:'C',commit:c}]}),
    n('E','approval',['D'],{startedAt:at,verifiedInputs:[{nodeId:'A',commit:a},{nodeId:'C',commit:c}]}),
    n('F','route',['E'],{action:'merge'})];
}
describe('explicit task control: ordinary progress is not a delivery',()=>{
  it.each(['user','pm'] as const)('ordinary completion by %s advances without running the producer or inventing outputs',async actor=>{
    const start=init([n('A','implement',[],{files:['out.txt'],deliverables:[{path:'out.txt'}]}),n('B','route',['A'])],
      {artifactGate:'nonempty-files-v1',...(actor==='pm'?{supervisor:newSupervisorFacts()}:{})});
    const event=setStatus('A','completed',1,actor);let state=reduce(start,event);
    const run=r(state);
    if(actor==='pm') {
      expect(run.nodes.A).toEqual(start.runs[runId]!.nodes.A);
      expect(nodeControlReceipt(run,actor,event.requestId)).toBeUndefined();
      return;
    }
    expect(run.nodes.A).toMatchObject({finishedAt:at,completion:{mode:'manual_user',actor,at,reason:'because'}});
    for(const key of ['startedAt','publishedCommit','handoff','delivery','verification','dispatch']) expect(run.nodes.A![key as keyof NodeFacts]).toBeUndefined();
    expect(deriveNodeStatus(run,run.nodes.A!)).toBe('completed');
    expect(readyNodes(run).map(n=>n.id)).toEqual(['B']);expect(reduce(state,event)).toBe(state);
    expect(nodeControlReceipt(run,actor,event.requestId)?.graphVersion).toBe(2);
    const events:OrchestratorEvent[]=[];
    const deps:AdvanceDeps={getRun:()=>r(state),emit:async e=>{events.push(e);state=reduce(state,e)},runner:{run:vi.fn()},
      resolveAgent:()=>undefined,workspaceFor:()=>({prepare:vi.fn(),release:vi.fn()}),now:()=>at};
    const result=await advanceRun(runId,deps);
    expect(result.executed).toEqual(['B']);expect(deps.runner.run).not.toHaveBeenCalled();
    expect(events.some(e=>'nodeId' in e&&e.nodeId==='A')).toBe(false);
  });
  it('blocks concrete missing dependencies and protected gates, even without an artifact gate',()=>{
    const state=reduce(init([n('A','implement',[],{deliverables:[{path:'sorted.json'}]}),
      n('B','implement',['A'],{files:['sorted.json']}),n('D','review',['A']),n('E','approval',['A']),
      n('F','route',['A'],{action:'merge'}),n('other','route',['A'])]),setStatus('A','skipped'));
    const run=r(state);
    for(const id of ['B','D','E','F']){
      expect(upstreamGateBlock(run,run.nodes[id]!)).toContain('sorted.json');
      expect(deriveNodeStatus(run,run.nodes[id]!)).toBe('pending');
    }
    expect(run.nodes.A!.completion?.mode).toBe('skipped');
    expect(readyNodes(run).map(n=>n.id)).toEqual(['other']);
    for(const id of ['D','E','F'])expect(reduce(state,setStatus(id,'completed',2))).toBe(state);
  });
  it('manual completion is not a shortcut past an unmet upstream human gate',()=>{
    const start=init([n('approve','approval'),n('B','implement',['approve']),n('C','route',['B']),n('check','route',['approve'],{action:'checkpoint'})]);
    expect(reduce(start,setStatus('check','completed'))).toBe(start);
    const run=r(reduce(start,setStatus('B','completed')));
    expect(upstreamGateBlock(run,run.nodes.C!)).toContain('approve');
    expect(readyNodes(run).map(n=>n.id)).not.toContain('C');
  });
  it('refuses active workers; stale completed/failed/session/publication cannot overwrite a stop + manual outcome',()=>{
    const start=init([n('A','implement',[],{startedAt:at})]);expect(reduce(start,setStatus('A','completed'))).toBe(start);
    const st=reduce(start,{type:'node.interrupted',runId,nodeId:'A',at,reason:'stopped'});
    const manual=reduce(st,setStatus('A','completed'));
    for(const e of [
      {type:'node.completed',publishedCommit:a},{type:'node.failed',reason:'late'},{type:'agent.session',sessionId:'old',agentId:'old'},
      {type:'node.published',commit:a,fingerprint:'fp'},{type:'node.interrupted',reason:'old'}]){
      expect(reduce(manual,{runId,nodeId:'A',at,...e} as OrchestratorEvent)).toBe(manual);
    }
  });
  it('resets only A, preserves B and C + original approval history, rechecks D/E/F; explicit cascade also resets C',()=>{
    const base=init(graph());base.approvals=[{id:'old',runId,nodeId:'E',requestedAt:at,status:'pending'}];
    const cmd={kind:'reset_node',nodeId:'A',reason:'bug',holdAfter:true} as const;
    const p=previewNodeControl(r(base),cmd);
    expect(p).toMatchObject({reset:['A'],preserved:['B','C'],revalidate:['D','E','F'],approvals:['E']});
    const state=reduce(base,command(cmd));
    const run=r(state);expect(run.nodes.B).toBe(r(base).nodes.B);expect(run.nodes.C).toBe(r(base).nodes.C);
    expect(run.nodes.D!.verdict).toBeUndefined();expect(run.nodes.A!.controlHold).toBe('bug');
    expect(state.approvals[0]).toMatchObject({status:'superseded',supersededAt:at});
    expect(reduce(state,{at,runId,type:'approval.decided',approvalId:'old',nodeId:'E',decision:'approve',actor:'me'})).toBe(state);
    expect(upstreamGateBlock(run,run.nodes.D!)).toContain('A');
    const cascade=reduce(base,command({...cmd,scope:'downstream'}));expect(r(cascade).nodes.C!.finishedAt).toBeUndefined();
    expect(r(cascade).nodes.B).toBe(r(base).nodes.B);
  });
  it('a preserved integration commit is NOT accepted against a different input by an old approval or independent partial checks',()=>{
    const base=init(graph());const changed=reduce(base,command({kind:'reset_node',nodeId:'A',reason:'change'}));
    const run=r(changed);
    run.nodes.A={...run.nodes.A!,finishedAt:at,publishedCommit:b};
    run.nodes.D={...run.nodes.D!,finishedAt:at,verdict:'approved',verifiedInputs:[{nodeId:'A',commit:b}]};
    expect(upstreamGateBlock(run,run.nodes.E!)).toContain('复审');
    run.nodes.D.verifiedInputs!.push({nodeId:'C',commit:c});
    expect(upstreamGateBlock(run,run.nodes.E!)).toBeUndefined();
    run.nodes.E={...run.nodes.E!,finishedAt:at,verifiedInputs:[{nodeId:'A',commit:a},{nodeId:'C',commit:c}]};
    expect(upstreamGateBlock(run,run.nodes.F!)).toContain('重新审批');
    run.nodes.E.verifiedInputs=[{nodeId:'A',commit:b},{nodeId:'C',commit:c}];
    expect(upstreamGateBlock(run,run.nodes.F!)).toBeUndefined();
  });
  it('validates targeted review issues and refuses ambiguity or a non-ancestor; does not pick last implement',()=>{
    const run=r(init(graph()));expect(reworkTarget(run,run.nodes.D!)).toBeUndefined();
    expect(planMinimalRework(run,'D',['A'])?.reset).toEqual(['A']);
    expect(planMinimalRework(run,'D',['A','B'])?.reset).toEqual(['A','B']);
    for(const invalid of [[],['F'],['unknown'],['A','A']])expect(planMinimalRework(run,'D',invalid)).toBeUndefined();
    expect(parseReviewIssues('ISSUES: {"issues":[{"nodeId":"A","reason":"wrong order","files":["sort.ts"],"requiredChanges":["stable sort"]}]}\nVERDICT: CHANGES_REQUESTED')?.[0]?.nodeId).toBe('A');
    const issueLine='ISSUES: {"issues":[{"nodeId":"A","reason":"fix"}]}';
    const footer='\n\nBLACKBOARD: summary\n\nVERDICT: CHANGES_REQUESTED';
    expect(parseReviewIssues(issueLine+footer)?.[0]?.nodeId).toBe('A');
    expect(parseReviewIssues(issueLine+'\n'+issueLine+footer)).toBeUndefined();
    expect(parseReviewIssues(issueLine+'\nexample only'+footer)).toBeUndefined();
    expect(parseReviewIssues('ISSUES: not-json\nVERDICT: CHANGES_REQUESTED')).toBeUndefined();
  });
  it('accepts an exact structured verdict but never turns an unresolved failed review into an approval by human signature',()=>{
    const json=JSON.stringify({verdict:'changes_requested',issues:[{nodeId:'A',reason:'incorrect result',files:[],requiredChanges:[]}]});
    expect(parseVerdict(json)).toBe('changes_requested');expect(parseReviewIssues(json)?.[0]?.nodeId).toBe('A');
    expect(parseVerdict('{"verdict":"approved","issues":[{}]}')).toBeUndefined();
    const base=init(graph());base.approvals=[{id:'req',runId,nodeId:'D',requestedAt:at,status:'pending',reworkOnly:true}];
    const e:OrchestratorEvent={at,runId,type:'approval.decided',approvalId:'req',nodeId:'D',decision:'approve',actor:'human'};
    expect(reduce(base,e)).toBe(base);expect(reduce(base,{...e,decision:'reject'})).toBe(base);
    expect(reduce(base,{...e,decision:'reject',rework:{nodeIds:['A']}})).not.toBe(base);
  });
  it('affected active consumers remain fenced even though a self reset would preserve their completed work',()=>{
    const base=init(graph());r(base).nodes.C={...r(base).nodes.C!,startedAt:at,finishedAt:undefined};
    const cmd={kind:'reset_node',scope:'self',nodeId:'A',reason:'repair'} as const;
    expect(previewNodeControl(r(base),cmd).active).toContain('C');expect(reduce(base,command(cmd))).toBe(base);
  });
  it('human rejection atomically applies exact selected work without blind cascade; replayed decision cannot re-open twice',()=>{
    const base=init(graph());base.approvals=[{id:'req',runId,nodeId:'E',requestedAt:at,status:'pending'}];
    const e:OrchestratorEvent={type:'approval.decided',runId,at,approvalId:'req',nodeId:'E',decision:'reject',actor:'you',
      reason:'only repair sort',rework:{nodeIds:['A'],scope:'self',requestReReview:true},expectedGraphVersion:1};
    expect(reduce(base,{...e,expectedGraphVersion:2})).toBe(base);
    const next=reduce(base,e);expect(r(next).nodes.A!.finishedAt).toBeUndefined();expect(r(next).nodes.B).toBe(r(base).nodes.B);
    expect(r(next).nodes.C).toBe(r(base).nodes.C);expect(r(next).nodes.D!.evidenceStale?.reason).toBe('only repair sort');
    expect(next.approvals[0]?.status).toBe('rejected');expect(reduce(next,e)).toBe(next);
  });
  it('rechecks retained consumers without pulling unrelated work into review',()=>{
    const state=init([n('A','implement',[],{finishedAt:at}),n('B','implement',[],{finishedAt:at}),
      n('C','implement',['A'],{finishedAt:at}),n('E','approval',['C'],{startedAt:at})],{reviewAgentId:'reviewer'});
    state.approvals=[{id:'req',runId,nodeId:'E',requestedAt:at,status:'pending'}];
    const next=r(reduce(state,{type:'approval.decided',at,runId,nodeId:'E',approvalId:'req',decision:'reject',
      actor:'you',reason:'fix A',rework:{nodeIds:['A'],requestReReview:true}}));
    expect(next.nodes[next.nodeOrder.at(-1)!]!.dependsOn).toEqual(['A','C']);
  });
  it('deduplicates escalations and supersedes pending review decisions after rework',()=>{
    const state=init([n('A','implement',[],{finishedAt:at}),n('D','review',['A'])]);
    const event:OrchestratorEvent={type:'review.escalated',runId,at,nodeId:'D',
      record:{id:'req',runId,nodeId:'D',requestedAt:at,status:'pending'}};
    const pending=reduce(state,event);
    expect(reduce(pending,event)).toBe(pending);
    const next=reduce(pending,command({kind:'reset_node',scope:'self',nodeId:'A',reason:'repair'}));
    expect(next.approvals[0]?.status).toBe('superseded');
  });
  it('adds an optional review for a previously review-free approval only when requested and a reviewer is granted',()=>{
    const original=init([n('A','implement',[],{finishedAt:at}),n('E','approval',['A'],{startedAt:at})],{reviewAgentId:'reviewer'});
    original.approvals=[{id:'req',runId,nodeId:'E',requestedAt:at,status:'pending'}];
    const decide=(recheck:boolean):OrchestratorEvent=>({type:'approval.decided',at,runId,nodeId:'E',approvalId:'req',decision:'reject',
      actor:'you',reason:'fix A',rework:{nodeIds:['A'],requestReReview:recheck}});
    const yes=r(reduce(original,decide(true))),no=r(reduce(original,decide(false)));
    const id=yes.nodeOrder.at(-1)!;expect(yes.nodes[id]).toMatchObject({type:'review',agentId:'reviewer',dependsOn:['A']});
    expect(yes.nodes.E!.dependsOn).toContain(id);expect(no.nodeOrder).toEqual(['A','E']);
    expect(planMinimalRework({...r(original),reviewAgentId:undefined},'E',['A'],'self',true)).toBeUndefined();
    expect(nodeControlVersion(yes)).toBe(2);
  });
  it('keeps historical reset boundaries on precisely the affected scope, even when fingerprints are redacted from public views',()=>{
    const base=init(graph());
    const e=command({kind:'reset_node',scope:'self',nodeId:'A',reason:'repair'});
    const state=reduce(base,e);
    const publicEvent={...e,fingerprint:''};
    const borders=lastResetOf([publicEvent,publicEvent],r(state));
    expect([...borders.keys()]).toEqual(['A','D','E','F']);expect(borders.get('A')).toBe(0);
  });
  it.each([false,true])('persists layout+graph atomically, refuses stale edits, does not silently enable PM: supervised=%s',supervised=>{
    const base=init([n('A'),n('B')],supervised?{supervisor:newSupervisorFacts()}:{});
    const e:SupervisorCommandEvent={type:'supervisor.command',runId,at,expectedGraphVersion:1,receipt:{
      actor:'user',requestId:'layout',fingerprint:'one',kind:'amend',graphVersion:2,deliveryVersion:1,at,nodeIds:['A','B']},
      changes:[{kind:'remove-node',nodeId:'B'}],positions:{A:{x:36,y:72}}};
    const next=reduce(base,e);expect(r(next).nodeOrder).toEqual(['A']);expect(nodeControlVersion(r(next))).toBe(2);
    const detail=deriveRunDetail(r(next),[e],()=>undefined);expect(detail.nodes[0]?.position).toEqual({x:36,y:72});expect(detail.graphVersion).toBe(2);
    expect(!!r(next).supervisor).toBe(supervised);expect(reduce(next,e)).toBe(next);
    expect(reduce(base,{...e,positions:{B:{x:0,y:0}}})).toBe(base);
  });
});
