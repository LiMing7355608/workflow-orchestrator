import { verifyPlan } from '../src/plan-review.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentEventRelay, DEFAULT_AGENT_PROFILES, newSupervisorFacts, type OrchestratorEvent, type EventView } from '@orchestrator/core';
import { generateDag } from '@orchestrator/planner';
import { createOpenCodePmRunner } from '../src/opencode-pm.js';
import { bindPlanningRelay } from '../src/agent-activity.js';
import { createSupervisorOpenCodeInvoker, runSupervisorTurn } from '../src/supervisor-turn.js';
import { buildApp } from '../src/app.js';
import * as probe from '../src/probe.js';

const model = {agentId:'opencode',id:'fixture/flash',transport:'cli'};
const agent = { ...DEFAULT_AGENT_PROFILES.find(a => a.id === 'opencode')!, availability:'ready' as const, enabled:true };
// A real, inert child process. It cannot dispatch a model or run tools. Assert the
// same argv/cwd/environment that would reach the restricted CLI in production.
const script = `
let stdin = ''; for await (const part of process.stdin) stdin += part;
const send = o => process.stdout.write(JSON.stringify(o)+'\\n');
const nested=stdin.includes('nested-fixture');
if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(['run','--standalone','--archived','--format','json','-m',nested?'commandcode/minimax/minimax-m3.1-flash':'fixture/flash']) ||
    !process.env.OPENCODE_CONFIG_DIR || process.env.OPENCODE_CONFIG_DIR === process.cwd() ||
    process.env.OPENCODE_DISABLE_PROJECT_CONFIG !== '1' || JSON.parse(process.env.OPENCODE_PERMISSION).read !== 'allow' || process.env.OPENCODE_PURE !== '1' ||
    JSON.parse(process.env.OPENCODE_PERMISSION)['*'] !== 'deny' ||
    JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).permission['*'] !== 'deny') process.exit(2);
const text = t => send({type:'text',part:{type:'text',text:t}});
const tool = (tool,callID,status) => send({type:'tool_use',part:{tool,callID,state:{status,
  title:'PRIVATE_PATH',input:{command:'git status PRIVATE_ARG'},output:'PRIVATE_OUTPUT',
  metadata:{exit:1},time:{start:100,end:190}}}});
send({type:'step_start',sessionID:'PRIVATE_NATIVE_SESSION'});
send({type:'reasoning',part:{text:'PRIVATE_THOUGHT'}});
send({type:'text',part:{type:'reasoning',text:'PRIVATE_THOUGHT'}});
console.error('PRIVATE_STDERR');
if (stdin.includes('read-fixture')) tool('read','native-read','completed');
if (nested && stdin.includes('WORKFLOW_PLAN_CHECK_JSON')) text(JSON.stringify({summary:'已核对',findings:Array.from({length:17},(_,i)=>({severity:i===16?'required':'suggestion',text:'第'+i+'条',nodeIds:['impl']}))}));
else if (stdin.includes('planning-fixture')) text(JSON.stringify({title:'selection',summary:'summary',specVersion:'v1.0',nodes:[
  {id:'sort',type:'implement',title:'排序',description:'更新算法',files:['src/sort.ts'],agentId:'opencode',dependsOn:[],maxAttempts:3}]}));
else text(JSON.stringify({message:stdin.includes('denied-fixture')?'PRIVATE_UNACCEPTED':'已收到'}));
if (stdin.includes('denied-fixture')) {
  tool('bash','native-a','running'); tool('read','native-b','running');
  tool('read','native-b','error'); tool('bash','native-a','error');
  tool('PRIVATE_CUSTOM_TOOL','sk-PRIVATE_TOKEN','error');
  text('PRIVATE_UNACCEPTED');
}
if (stdin.includes('large-fixture')) text('x'.repeat(520000));
send({type:'step_finish',part:{reason:'stop',tokens:{input:1,output:2}}});
`;
function recorder() {
  const journal: OrchestratorEvent[] = [];
  let seq=0;
  const relay = createAgentEventRelay({now:()=>new Date(1_700_000_000_000+seq++).toISOString(),
    emit:async(event)=>{await Promise.resolve(); journal.push(event);}}, {runId:'r',agentId:'opencode'});
  return {journal,relay};
}
describe('restricted PM public trace', () => {
  let dir:string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(),'pm-trace-test-'));
    const fixture = join(dir,'fake-opencode.mjs');
    await writeFile(fixture,script);
    vi.spyOn(probe,'resolveExecutable').mockResolvedValue({command:process.execPath,prefixArgs:[fixture],path:fixture});
  });
  afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(dir,{recursive:true,force:true}); });

  it('executes the real multi-segment model contract once and preserves mandatory findings beyond row 12', async () => {
    const model='commandcode/minimax/minimax-m3.1-flash';
    const child=createOpenCodePmRunner();
    const run=vi.fn(child.run.bind(child));
    const result=await verifyPlan({runId:'v2-safe-fixture',goal:'nested-fixture',agent,model,runner:{run},
      workspace:{prepare:async()=>dir,release:async()=>{}},signal:new AbortController().signal,
      dag:{title:'fixture',summary:'isolated',specVersion:'v1',nodes:[{id:'impl',type:'implement',title:'功能',description:'实现',files:['src/app.ts'],dependsOn:[],maxAttempts:1}]}});
    expect(run).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({status:'checked',model,agentId:'opencode'});
    expect(result.findings).toHaveLength(17);
    expect(result.findings.at(-1)).toEqual({severity:'required',text:'第16条',nodeIds:['impl']});
  });

  it('accepts a validated PM response after an allowed native inspection', async () => {
    const {journal,relay}=recorder();
    const invoke=createSupervisorOpenCodeInvoker(createOpenCodePmRunner(),relay,300_000);
    expect(invoke.timeoutMs).toBe(300_000);
    const result=await runSupervisorTurn({model,context:{workspaceRoot:dir,runId:'r',turnId:'t',requestId:'p',document:'read-fixture',attempts:[]},invoke});
    await relay.flush();
    expect(result).toMatchObject({status:'ready',message:'已收到'});
    expect(journal.some(e=>e.type==='agent.output' && e.kind==='tool' && e.toolName==='read' && e.toolPhase==='tool_completed')).toBe(true);
    expect(JSON.stringify(journal)).not.toContain('PRIVATE_');
  });

  it('persists correlated native receipts in order on rejected turns, with no sensitive or proposed text', async () => {
    const {journal,relay}=recorder();
    const invoke=createSupervisorOpenCodeInvoker(createOpenCodePmRunner(),relay);
    const turn = (document:string) => runSupervisorTurn({model,context:{workspaceRoot:dir,runId:'r',turnId:'test-turn',requestId:'test-request',document,attempts:[]},invoke});
    expect(await turn('denied-fixture')).toEqual({status:'degraded',reason:'unavailable'});
    await relay.flush();
    const rows=journal.filter(e=>e.type==='agent.output');
    expect(rows.map(e=>e.kind)).toEqual(['status','tool','tool','tool','tool','tool','error']);
    expect(rows[0]).toMatchObject({processPhase:'cli_started',callId:expect.stringMatching(/^[0-9a-f-]{36}$/)});
    expect(rows[1]).toMatchObject({chunk:'bash',toolCallId:'native-a',toolPhase:'tool_started',toolEvidence:{source:'opencode',operation:'shell',command:'git status'}});
    expect(rows[3]).toMatchObject({chunk:'read',toolCallId:'native-b',toolPhase:'tool_failed'});
    expect(rows[4]).toMatchObject({chunk:'bash',toolCallId:'native-a',toolPhase:'tool_failed',toolEvidence:{exitCode:1,durationMs:90}});
    expect(rows[5]).toMatchObject({chunk:'tool'}); expect(rows[5]?.toolCallId).toBeUndefined();
    expect(new Set(rows.map(row=>row.callId)).size).toBe(1);
    expect(rows.map(e=>e.at)).toEqual([...rows].map(e=>e.at).sort());
    expect(JSON.stringify(journal)).not.toContain('PRIVATE_');
    // A second turn on the same run must not inherit tool receipts or its predecessor's ID.
    expect(await turn('clean-fixture')).toMatchObject({status:'ready',message:'已收到'});
    await relay.flush();
    const clean=journal.slice(rows.length).filter(e=>e.type==='agent.output');
    expect(clean.map(e=>e.kind)).toEqual(['status']);
    expect(clean[0]?.callId).not.toBe(rows[0]?.callId);
  });

  it('shows denied tools during graph planning without letting failed stdout recover a valid DAG',async () => {
    const {journal,relay}=recorder();
    const runner=bindPlanningRelay(createOpenCodePmRunner(),relay);
    const plan=(goal:string)=>generateDag(goal,[agent],{runner,workspace:{prepare:async()=>dir,release:async()=>{}},
      restrictedTextReply:true,onEvents:relay.forward},{agentId:agent.id,model:model.id,runId:'r',maxAttempts:1});
    const rejected=plan('planning-fixture denied-fixture');
    await expect(rejected).rejects.toThrow('工具调用');
    await relay.flush();
    const rows=journal.filter(e=>e.type==='agent.output');
    expect(rows.map(e=>e.kind)).toContain('tool');
    expect(rows[0]).toMatchObject({kind:'status',processPhase:'cli_started'});
    expect(rows.filter(e=>e.kind==='tool').every(e=>e.callId===rows[0]?.callId)).toBe(true);
    expect(rows.some(e=>e.kind==='text')).toBe(false);
    expect(JSON.stringify(journal)).not.toContain('PRIVATE_');
  });

  it('returns a normal tool-free graph, keeps public output order and never fabricates a native tool',async () => {
    const {journal,relay}=recorder();
    const result=await generateDag('planning-fixture',[agent],{runner:bindPlanningRelay(createOpenCodePmRunner(),relay),
      workspace:{prepare:async()=>dir,release:async()=>{}},restrictedTextReply:true,onEvents:relay.forward},
      {agentId:agent.id,model:model.id,runId:'r',maxAttempts:1});
    await relay.flush();
    expect(result.dag.nodes[0]?.id).toBe('sort');
    const rows=journal.filter(e=>e.type==='agent.output');
    expect(rows.map(e=>e.kind)).toEqual(['status','text','usage']);
    expect(JSON.stringify(journal)).not.toContain('PRIVATE_');
  });

  it('serves and replays the same tool receipts from the actual PM conversation endpoint',async () => {
    vi.stubEnv('AGENT_RUNNER','real'); vi.stubEnv('AGENT_WORKSPACE','temp');
    vi.stubEnv('AGENT_WORKTREE_DIR',join(dir,'work')); vi.stubEnv('AGENT_ARTIFACT_DIR',join(dir,'artifacts'));
    vi.spyOn(probe,'probeCatalog').mockResolvedValue([agent]);
    const options={catalog:[agent],logPath:join(dir,'logs','events.jsonl'),logger:false,
      runner:{run:vi.fn(async()=>{throw new Error('unrelated execution runner was invoked');})}};
    let ctx=await buildApp(options);
    const id='pm-trace-api',at=new Date().toISOString();
    const view=async()=> (await ctx.app.inject('/api/runs/'+id)).json() as {events:EventView[]};
    try {
      await ctx.store.emit({type:'run.created',at,runId:id,run:{id,title:'fixture',summary:'',goal:'test',
        workspaceRoot:dir,stage:'execute',createdAt:at,frozenAt:at,specVersion:'v1',
        supervisor:newSupervisorFacts(),plannerAgentId:'opencode',roleModels:{plan:model.id},nodes:{},nodeOrder:[]}});
      const posted=await ctx.app.inject({method:'POST',url:'/api/runs/'+id+'/messages',payload:{text:'denied-fixture'}});
      expect(posted.statusCode,posted.body).toBe(200);
      await vi.waitFor(()=>expect(ctx.store.eventsForRun(id).some(e=>e.type==='orchestrator.message' && e.role!=='user')).toBe(true));
      const before=await view(),tools=before.events.filter(e=>e.kind==='tool');
      expect(tools).toHaveLength(5);
      expect(tools[3]).toMatchObject({toolName:'bash',toolPhase:'tool_failed',toolCallId:'native-a',callId:tools[0]?.callId,
        toolEvidence:{source:'opencode',command:'git status',exitCode:1,durationMs:90}});
      expect(before.events.some(e=>e.kind==='text')).toBe(false);
      expect(JSON.stringify(before)).not.toContain('PRIVATE_');
      expect(ctx.store.eventsForRun(id).some(e=>e.type==='supervisor.command')).toBe(false);
      await ctx.app.close();
      ctx=await buildApp(options);
      // Poll cursor IDs are deliberately regenerated for a new server epoch. Host call
      // IDs, native call IDs, timestamps and public evidence must survive unchanged.
      const facts = (e:EventView) => [e.at,e.callId,e.toolName,e.toolPhase,e.toolCallId,e.toolEvidence];
      expect((await view()).events.filter(e=>e.kind==='tool').map(facts)).toEqual(tools.map(facts));
      expect(options.runner.run).not.toHaveBeenCalled();
    } finally { await ctx.app.close(); }
  });

  it('fails closed when an accepted public reply would exceed the bounded buffer',async() => {
    const {journal,relay}=recorder();
    const result=await runSupervisorTurn({model,context:{workspaceRoot:dir,runId:'r',turnId:'test-turn',requestId:'test-request',document:'large-fixture',attempts:[]},
      invoke:createSupervisorOpenCodeInvoker(createOpenCodePmRunner(),relay)});
    await relay.flush();
    expect(result.status).toBe('degraded');
    expect(journal.some(e=>e.type==='agent.output' && (e.kind==='text' || e.kind==='tool'))).toBe(false);
  });
});
