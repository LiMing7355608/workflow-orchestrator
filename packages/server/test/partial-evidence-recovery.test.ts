import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {DEFAULT_AGENT_PROFILES,newSupervisorFacts,type NodeFacts,type RunFacts} from '@orchestrator/core';
import {it,expect,afterEach,vi} from 'vitest';
import {buildApp} from '../src/app.js';
import {missingDelivery,requiredCaptureBrowser} from '../src/partial-evidence.js';
import {buildSupervisorContext} from '../src/supervisor-turn.js';
import {GitWorktreeWorkspace} from '../src/workspace.js';
import {saveTaskDelivery} from '../src/deliveries.js';
const sim=vi.hoisted(()=>({browser:true,pm:0,swap:false}));
vi.mock('../src/partial-evidence.js',async orig=>{
 const real=await orig<typeof import('../src/partial-evidence.js')>();
 return {...real,localCaptureBlock:(n:NodeFacts)=>real.localCaptureBlock(n,async()=>sim.browser)};
});
vi.mock('../src/supervisor-turn.js',async orig=>{
 const real=await orig<typeof import('../src/supervisor-turn.js')>();
 return {...real,runSupervisorTurn:async()=>{
  sim.pm++;return {status:'ready',message:'只补齐同一候选的缺项',command:{kind:'rescue',nodeId:'offline-candidate',reason:'补齐同一候选的真实缺项',...(sim.swap&&{agentId:'other'})}};
 }};
});
const pages=['dashboard','circulation','catalog','copies','readers','inventory'];
const baseFiles=['v2/release/Smart-Library-OS-V2-offline.zip','v2/release/manifest.json','v2/release/README.md','v2/release/recover.ps1','v2/evidence/candidate/visual-matrix.json','v2/evidence/candidate/performance-samples.csv','v2/evidence/candidate/offline-rehearsal.json','v2/evidence/candidate/verification-evidence.zip',...pages.map(p=>'visuals/captures/v2/candidate/edge-1920-'+p+'.png')];
const missing=[1920,1280,1366,2560].flatMap(w=>pages.map(p=>'visuals/captures/v2/candidate/chrome-'+w+'-'+p+'.png'));
const stated=[...baseFiles,...missing],desc=stated.map(path=>({path,description:missing.includes(path)?'Chrome 指定视口实机截图。':'已冻结的交付项'}));
const nid='offline-candidate',id='run-test-real-matrix-shape',sid='ses_original_test',at='2026-12-30T09:34:51.041Z',model='commandcode/deepseek/deepseek-v4.1-flash';
const reason='节点产物保存失败：未找到已写入的交付文件。'+missing.join('、');
const planNode:NodeFacts={id:nid,type:'implement',title:'构建版本绑定的离线候选包并实测正式矩阵',description:'测试隔离，不连接模型。',agentId:'opencode',files:[...stated,'helper/**'],deliverables:desc,dependsOn:[],attempts:0,maxAttempts:3};
const stamp:NodeFacts={...planNode,failureReason:reason,recovery:{revision:'rev',storage:'evidence',fileCount:14,files:baseFiles.map(path=>({path,bytes:3})),removed:[],recoveryMissing:missing}};
it('only uses a complete set of declared paths in a host recovery receipt; filenames alone and alternatives never select a browser',()=>{
 expect(missingDelivery(stamp)).toEqual({saved:14,missing});
 expect(requiredCaptureBrowser(stamp)).toBe('Chrome');
 for(const text of ['Chrome 或 Edge 实机截图','示意截图','截图','Chrome real-browser screenshot, optional','Chrome + Edge 实机截图'])
  expect(requiredCaptureBrowser({...stamp,deliverables:desc.map(d=>({...d,description:text}))})).toBeUndefined();
 expect(requiredCaptureBrowser({...stamp,deliverables:desc.map(d=>({...d,description:'Microsoft Edge 实机截图'}))})).toBe('Edge');
 for(const changed of [{...stamp,recovery:undefined},{...stamp,publication:{commit:'a'}},{...stamp,recovery:{...stamp.recovery!,recoveryMissing:[...missing,missing[0]!]}}])
  expect(missingDelivery(changed as NodeFacts)).toBeUndefined();
});
afterEach(()=>{sim.pm=0;sim.swap=false;sim.browser=true;vi.unstubAllEnvs()});
it.each(['same attempt','browser absent','changed bytes','new missing file','extra in-scope file','prior downstream approval','model reassignment'] as const)('actual host PM gate and ordinary run retry: %s',async mode=>{
 const root=await mkdtemp(join(tmpdir(),'matrix-recovery-host-')); const path=join(root,'project'),trees=join(root,'trees');
 await mkdir(path); const git=(...a:string[])=>execFileSync('git',['-C',path,'-c','user.name=QA','-c','user.email=test@local.invalid',...a],{windowsHide:true,stdio:'pipe'});
 git('init','-q');git('commit','-q','--allow-empty','-m','baseline');
 vi.stubEnv('AGENT_WORKSPACE','git');vi.stubEnv('AGENT_WORKTREE_DIR',trees);vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));vi.stubEnv('AGENT_RUNNER','mock');
 sim.browser=mode!=='browser absent';sim.swap=mode==='model reassignment';
 const client={...DEFAULT_AGENT_PROFILES.find(p=>p.id==='opencode')!,enabled:true,availability:'ready' as const,defaultModel:model};
 const seen:{session?:string;cwd:string;agent:string;model?:string}[]=[];
 const ctx=await buildApp({logPath:join(root,'state','events.jsonl'),catalog:[client],logger:false,runner:{run:async(req,feed)=>{
  if(req.nodeId!==nid)return {ok:false,exitCode:1,output:'unexpected node'};
  seen.push({session:req.sessionId,cwd:req.cwd,agent:req.agentId,model:req.model});
  if(req.sessionId!==sid||req.model!==model)throw Error('original lane changed');
  feed(JSON.stringify({type:'step_start',sessionID:sid})+'\n');
  for(const f of missing)await writeFile(join(req.cwd,f),'test-only synthetic bytes; no real evidence is produced');
  return {ok:true,exitCode:0,output:'test-only completion'};
 }}});
 try{
  const gate:NodeFacts={id:'human-review',type:'approval',title:'人工验收',description:'不代签',files:[],dependsOn:[nid],attempts:0,maxAttempts:1};
  const sibling:NodeFacts={id:'already-approved',type:'approval',title:'上游冻结审批',description:'',files:[],dependsOn:[],attempts:0,maxAttempts:1,finishedAt:at};
  const run:RunFacts={id,stage:'execute',title:'隔离恢复测试',goal:'',summary:'',workspaceRoot:path,createdAt:at,specVersion:'v2',supervisor:newSupervisorFacts(),implementAgentId:'opencode',roleModels:{implement:model},nodeOrder:[sibling.id,nid,gate.id],nodes:{[nid]:planNode,[gate.id]:gate,[sibling.id]:sibling}};
  await ctx.store.registerProjectRun(id,path);await ctx.store.emit({type:'run.created',at,runId:id,run});await ctx.store.emit({type:'run.frozen',at,runId:id});
  const ws=new GitWorktreeWorkspace(path,trees);const cwd=await ws.prepare(id,nid,[]);
  for(const f of baseFiles){await mkdir(dirname(join(cwd,f)),{recursive:true});await writeFile(join(cwd,f),'old');}
  const recovery=await saveTaskDelivery({root:path,runId:id,nodeId:nid,cwd,deliverables:desc,recovery:true});expect(recovery?.fileCount).toBe(14);expect(recovery?.recoveryMissing).toEqual(missing);
  await ctx.store.emit({type:'node.started',at,runId:id,nodeId:nid,dispatch:{at,trigger:'automatic',agentId:'opencode',agentLabel:'OpenCode',policy:'accept-edits',modelSource:'role',requestedModel:model,resumed:false}});
  await ctx.store.emit({type:'agent.session',at,runId:id,nodeId:nid,agentId:'opencode',sessionId:sid});
  await ctx.store.emit({type:'node.recovery.saved',at,runId:id,nodeId:nid,delivery:recovery!});
  if(mode==='changed bytes')await writeFile(join(cwd,baseFiles[0]!),'NEW');
  if(mode==='new missing file')await writeFile(join(cwd,missing[0]!),'user addition');
  if(mode==='extra in-scope file'){await mkdir(join(cwd,'helper'));await writeFile(join(cwd,'helper','manual.txt'),'protected');}
  if(mode==='prior downstream approval')await ctx.store.emit({type:'approval.requested',at,runId:id,record:{id:'old-gate',runId:id,nodeId:gate.id,status:'pending',requestedAt:at}});
  await ctx.store.emit({type:'node.failed',at,runId:id,nodeId:nid,reason});
  const state=()=>ctx.store.snapshot.runs[id]!,audit=()=>ctx.store.eventsForRun(id);
  const body=JSON.parse(buildSupervisorContext(state(),audit(),[],undefined,undefined,undefined,nid).document);
  expect(body.nodes.find((n:{id:string})=>n.id===nid).recovery).toMatchObject({fileCount:14,missingCount:24,requiredCaptureBrowser:'Chrome'});
  const msgs=()=>audit().flatMap(e=>e.type==='orchestrator.message'?[e.text]:[]);
  if(mode==='same attempt'){
   await vi.waitFor(()=>expect(state().nodes[nid]?.delivery?.fileCount,msgs().join('|')).toBe(38),{timeout:12_000,interval:70});
   expect(seen).toEqual([{session:sid,cwd,agent:'opencode',model}]);expect(state().supervisor?.rescueUsed[nid]).toBe(true);
   expect(await readFile(join(cwd,baseFiles[0]!),'utf8')).toBe('old');expect(state().nodes[sibling.id]?.finishedAt).toBe(at);
   expect(state().completedAt).toBeUndefined();
  }else{
   await vi.waitFor(()=>expect(msgs().join('|')).toMatch(mode==='browser absent'?/缺 24 张 Chrome/:mode==='changed bytes'||mode==='new missing file'?/恢复文件|恢复快照|未经核验/:mode==='extra in-scope file'?/未被原恢复快照/:mode==='prior downstream approval'?/作废现有审批|需人工决定|当前|补救/:/不能更换/),{timeout:7000,interval:60});
   expect(seen).toHaveLength(0);expect(state().nodes[nid]?.failureReason).toBe(reason);expect(state().supervisor?.rescueUsed[nid]).toBeUndefined();
   if(mode==='browser absent')expect(sim.pm).toBe(0);
   if(mode==='changed bytes')expect(await readFile(join(cwd,baseFiles[0]!),'utf8')).toBe('NEW');
   if(mode==='extra in-scope file')expect(await readFile(join(cwd,'helper','manual.txt'),'utf8')).toBe('protected');
  }
  expect(audit().filter(e=>e.type==='node.failed'&&e.nodeId===nid)).toHaveLength(1);
 }finally{await ctx.app.close();await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:40});}
},24_000);
