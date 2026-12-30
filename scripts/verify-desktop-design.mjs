
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, mkdtemp, rm, realpath, writeFile, lstat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const exe = process.argv[2];

const temp = await mkdtemp(join(tmpdir(), 'workflow-ui-check-'));
const profile = join(temp, 'profile');
const data = join(temp, 'data');
const project = join(temp, 'mock-project');
await Promise.all([mkdir(profile), mkdir(data), mkdir(project)]);

const graphId='run-desktop-design-fixture';
const insightId='run-desktop-insight-fixture';
const nodeEvidenceId='run-desktop-node-evidence';
const acceptanceId='run-desktop-acceptance-route';
const historyId='run-desktop-history-fixture';
const offlineId='run-desktop-offline-p1';
const offlineWorkspace=join(temp,'offline-project');
const mixId='run-desktop-usage-mix';
const denseId='run-desktop-dense-workflow';
const longId='run-desktop-layered-workflow';
const at=new Date().toISOString();
const shapes=[
 ['core','实现核心状态与动作',[]],['render','实现只读渲染层',[]],
 ['assemble','组装入口与交互',['core','render']],['tests','实现浏览器验收',['core','render']],
 ['review','审查验收结果',['assemble','tests']],['approve','人工验收与发布',['review']],
];
const nodes=Object.fromEntries(shapes.map(([id,title,dependsOn])=>[id,{id,title,dependsOn,description:'桌面视觉回放夹具',type:id==='review'?'review':id==='approve'?'approval':'implement',agentId:id==='review'?'dsh-acp':'claude',attempts:1,maxAttempts:2,files:[]}]));
const denseNodes=Object.fromEntries([['start',[]],...Array.from({length:12},(_,i)=>['branch'+i,['start']]),['finish',['start',...Array.from({length:12},(_,i)=>'branch'+i)]]].map(([id,dependsOn],i)=>[id,{...nodes.core,id,title:'任务 '+(i+1)+' · 桌面窗口和多 Agent 项目流程验收',dependsOn}]));
// Anonymized 15-task shape of the desktop complaint. Names and history are fixtures.
const ranksDependencies=[[],[1],[1,2],[3],[4],[4],[5],[4],[7,8],[7,9],[8,9],[10,11],
  Array.from({length:12},(_,i)=>i+1),[13],[14]];
const rankNames=['建立桌面工程基线','接入本地数据与替换接口','实现搜索与键盘浏览','实现详情与标签页','实现收藏和离线访问',
  '实现本地发布与草稿恢复','验证长列表性能','实施内容安全边界','验证 Windows 安装与回退','执行端到端验收',
  '核对生产接入条件','完善实验与交付计划','全链路交叉核对','人工批准发布','集成交付'];
const layeredNodes=Object.fromEntries(ranksDependencies.map((pre,i)=>{
  const id='step'+(i+1);
  return [id,{...nodes.core,id,title:'T'+(i+1)+' '+rankNames[i],type:i===12?'review':i===13?'approval':i===14?'route':'implement',dependsOn:pre.map(n=>'step'+n)}];
}));


const toolAuditRun='run-desktop-public-tool-audit';
const previewRun='run-desktop-published-preview';
const previewNode='web-page';
const previewRevision='ae3367d2-1ca1-47d0-b9dc-b10000000001';
const previewCopy='<link rel="stylesheet" href="./layout.css"><main><h1>巡点交付版 · 网页实机验证</h1><p>仅来自发布的 Git 对象</p><details><summary>现场检查项</summary><p>报告可读</p></details></main>';
const previewCss='h1 { color: #234578 }';
let previewCommit='';

const liveFullstack=process.env.WORKFLOW_RUNTIME_DESKTOP_FULLSTACK==='1';
const liveRun='run-native-live-preview';
const liveRevision='13673a7f-fca8-4936-9eca-d9b092d88b71';
const liveCommit='51'.repeat(20);
const liveTitle='独立桌面验收 · 可交互成品';
const liveHtml='<!doctype html><meta charset="utf-8"><title>运行验收样例</title>'+
  '<main><button id="increment">点击一次</button><output id="count">0</output></main><script src="./counter.js"></script>';
if(process.argv[3]==='run-preview-live'){
  try {
    const root=await realpath(project), fixture=join(temp,'release-snapshot');
    await mkdir(fixture);
    const site=liveFullstack?join(fixture,'frontend'):fixture;
    if(liveFullstack){
      const backend=join(fixture,'backend'), npm=join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
      await Promise.all([mkdir(site),mkdir(backend)]);
      await writeFile(join(site,'package.json'),JSON.stringify({private:true,devDependencies:{vite:'6.4.6'}}));
      const env={SystemRoot:process.env.SystemRoot,PATH:dirname(process.execPath),HOME:temp,USERPROFILE:temp,
        TEMP:temp,TMP:temp,npm_config_cache:join(temp,'npm-cache')};
      execFileSync(process.execPath,[npm,'install','--package-lock-only','--ignore-scripts','--no-audit','--no-fund',
        '--registry=https://registry.npmjs.org/','--fetch-retries=1'],{cwd:site,env,windowsHide:true,timeout:90_000});
      await writeFile(join(backend,'main.py'),'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/api/counter")\ndef counter(): return {"count": 1}\n');
      await writeFile(join(backend,'requirements.txt'),'fastapi\nuvicorn\n');
    }
    await writeFile(join(site,'index.html'),liveFullstack?liveHtml.replace('<script ','<script type="module" '):liveHtml,'utf8');
    await writeFile(join(site,'counter.js'),liveFullstack?
      'document.documentElement.dataset.fixture="ready";document.querySelector("#increment").onclick=async()=>{const o=document.querySelector("#count");o.dataset.clicked="1";try{const r=await fetch("/api/counter");o.dataset.response=String(r.status);if(r.ok)o.value=String((await r.json()).count);}catch(e){o.dataset.response=e.message;}};':
      'let value=0; document.querySelector("#increment").onclick=()=>document.querySelector("#count").value=String(++value);','utf8');
    // Use the production writer so the test obeys the exact classic ZIP profile.
    const {writeProjectZip}=await import('../packages/server/src/project-zip.ts');
    const dir=join(root,'.workflow-orchestrator','runs',liveRun);
    await mkdir(join(dir,'output'),{recursive:true});
    const archive={...await writeProjectZip(fixture,join(dir,'output',liveRevision+'.zip')),commit:liveCommit};
    await writeFile(join(root,'index.html'),'<h1>未交付的工作树内容</h1>','utf8');
    const steps=[{path:'index.html',bytes:Buffer.byteLength(liveHtml)}];
    await mkdir(join(data,'.project-runs'),{recursive:true});
    await writeFile(join(data,'.project-runs',liveRun+'.json'),JSON.stringify({workspaceRoot:root,createdHere:true}));
    await writeFile(join(dir,'events.jsonl'),[
      {type:'run.created',at,runId:liveRun,run:{id:liveRun,title:liveTitle,goal:'实机检查静态应用的脚本交互',summary:'隔离合成验收',
        specVersion:'v1',createdAt:at,frozenAt:at,stage:'execute',workspaceRoot:root,nodeOrder:['integrate'],
        nodes:{integrate:{...nodes.core,id:'integrate',title:'最终集成',dependsOn:[],action:'merge',files:['index.html']}}}},
      {type:'node.started',at,runId:liveRun,nodeId:'integrate'},
      {type:'node.merged',at,runId:liveRun,nodeId:'integrate',branch:'fixture-release',merged:[],commit:liveCommit},
      {type:'node.completed',at,runId:liveRun,nodeId:'integrate',publishedCommit:liveCommit,
        delivery:{revision:liveRevision,files:steps,fileCount:steps.length,removed:[],archive}},
      {type:'run.completed',at,runId:liveRun}
    ].map(entry=>JSON.stringify(entry)+'\n').join(''));
  } catch(error) {
    // For opt-in dependency and archive setup failures, no Electron child exists yet.
    const abs=await realpath(temp), baseTemp=await realpath(tmpdir());
    if(dirname(abs).toLowerCase()===baseTemp.toLowerCase() && /^workflow-ui-check-[a-z\d]+$/i.test(abs.slice(baseTemp.length+1)))
      await rm(abs,{recursive:true,force:true,maxRetries:4,retryDelay:200});
    throw error;
  }
}


const compareBase='run-desktop-compare-v1', compareCurrent='run-desktop-compare-v2';
const compareTask=(id,title)=>({...nodes.core,id,title,dependsOn:[],files:[]});
const compareBefore={stable:compareTask('stable','同一任务的执行变化'),old:compareTask('old','仅基准的任务')};
const compareAfter={stable:compareTask('stable','同一任务的执行变化'),next:compareTask('next','仅本次的任务')};
const compareFixture=(id,planned,iteration)=>({type:'run.created',at,runId:id,run:{id,
  title:id===compareBase?'隔离验收 · 基准运行':'隔离验收 · 本次运行',
  goal:'核对两次运行记录',summary:'运行对比测试夹具',specVersion:'v1',createdAt:at,frozenAt:at,stage:'execute',
  nodeOrder:Object.keys(planned),nodes:planned, ...(iteration?{iteration}:{})}});
const comparisonEvents=[
  compareFixture(compareBase,compareBefore),
  ...Object.keys(compareBefore).map(nodeId=>({type:'node.completed',at,runId:compareBase,nodeId})),
  {type:'run.completed',at,runId:compareBase},
  compareFixture(compareCurrent,compareAfter,{parentRunId:compareBase,baseCommit:'e'.repeat(40),generation:2}),
  {type:'node.failed',at,runId:compareCurrent,nodeId:'stable',reason:'隔离夹具：失败结果'},
  {type:'node.completed',at,runId:compareCurrent,nodeId:'next'},
];

const recoveryRun='run-desktop-recovery-workbench';
const recoveryNodes=Object.fromEntries([
  ['failed-core','失败的上游任务',[]],
  ['blocked-direct','直接受影响',['failed-core']],
  ['blocked-transitive','传递受影响',['blocked-direct']],
  ['parallel-safe','另一条并行支线',[]],
  ['already-complete','已完成历史任务',[]],
].map(([id,title,dependsOn])=>[id,{...nodes.core,id,title,dependsOn}]));
const recoveryEvents=[
  {type:'run.created',at,runId:recoveryRun,run:{id:recoveryRun,title:'恢复工作台 · 隔离验收',
    goal:'核对失败、传递影响和独立分支',summary:'不执行任何恢复命令',specVersion:'v1',stage:'execute',
    createdAt:at,frozenAt:at,nodeOrder:Object.keys(recoveryNodes),nodes:recoveryNodes}},
  {type:'node.started',at,runId:recoveryRun,nodeId:'failed-core'},
  {type:'node.failed',at,runId:recoveryRun,nodeId:'failed-core',reason:'隔离验收：上游任务未完成'},
  {type:'node.completed',at,runId:recoveryRun,nodeId:'already-complete'},
];

const archiveRun='run-desktop-delivery-library';
const archiveCommit='e'.repeat(40);
const archiveRevision='9ac04fb4-ed12-4023-987d-ff1000000001';
const archiveStaleRevision='9ac04fb4-ed12-4023-987d-ff1000000002';
const archiveNodes=Object.fromEntries([
 ['published','巡点 · 离线提交'],['stale','巡点 · 旧校验'],['candidate','巡点 · 拒绝候选']
].map(([id,title])=>[id,{...nodes.core,id,title,deliverables:[{path:'report.json'}]}]));
const archiveEvents=[
 {type:'run.created',at,runId:archiveRun,run:{id:archiveRun,title:'巡点交付档案测试',summary:'历史版本校验',goal:'核验跨运行交付窗口',specVersion:'v1',artifactGate:'nonempty-files-v1',frozenAt:at,stage:'execute',createdAt:at,nodeOrder:Object.keys(archiveNodes),nodes:archiveNodes}},
 ...['published','stale'].flatMap((nodeId,i)=>{
   const commit=i?'f'.repeat(40):archiveCommit,revision=i?archiveStaleRevision:archiveRevision;
   const delivery={revision,files:[{path:'report.json',bytes:20}],fileCount:1,removed:[]};
   return [{type:'node.started',at,runId:archiveRun,nodeId},
     {type:'node.completed',at,runId:archiveRun,nodeId,publishedCommit:commit,delivery,verification:{
       rule:'nonempty-files-v1',status:'passed',at,commit:i?'d'.repeat(40):commit,revision,
       checks:[{path:'report.json',status:'passed',reason:'隔离档案记录：版本已核验。',bytes:20}]
     }}];
 }),
 {type:'node.failed',at,runId:archiveRun,nodeId:'candidate',reason:'候选件不属于正式交付'},
];
const fleetRun = 'run-native-compact-fleet';
const fleetFocus = 'fleet-19';
const fleetNodes = Object.fromEntries(Array.from({length:20}, (_, i) => {
  const id='fleet-'+i;
  const agentId=i<10 ? 'member-'+String(i).padStart(2,'0') : 'opencode';
  const modelSlot=i<10 ? undefined : i===10?'I1':'I2';
  return [id,{...nodes.core,id,agentId,modelSlot,title:'隔离集群任务 '+i}];
}));
const fleetEvents = [{type:'run.created',at,runId:fleetRun,run:{
  id:fleetRun,title:'桌面集群四行专项',goal:'隔离验收',summary:'只阅读隔离夹具',workspaceRoot:project,
  specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:Object.keys(fleetNodes),nodes:fleetNodes,
  modelGrants:{implement:['medium','high'].map(reasoning=>({agentId:'opencode',model:'workbench/trial',reasoning})),review:[]},
}}];
const decisionRoom='meeting-b0000000-0000-4000-8000-000000000001';
const decisionRun='run-native-meeting-decision';
const decisionCase='同时发出两笔预约';
const decisionExpected='一次成功，一次冲突，只新增一笔';
const decisionPath='checks/reservations.json';
const isPmTrial=process.argv.includes('pm-meeting-trial');
if(process.argv.includes('decision-trace') || isPmTrial) {
  const workspaceRoot=await realpath(project);
  const directory=join(workspaceRoot,'.workflow-orchestrator');
  await mkdir(join(directory,'meetings',decisionRoom),{recursive:true});
  await mkdir(join(directory,'runs',decisionRun),{recursive:true});
  await mkdir(join(data,'meetings'),{recursive:true});
  const title='同一设备同时预约';
  const review={revision:1,number:2,phase:'delivered',outcome:'converged',reviewers:[],reviews:[],warnings:[],investigations:[],
    openIssueIds:[],checks:[{issueId:'overlap',verdict:'addressed',taskIds:['T1'],reason:'已经纳入复验'}],
    evidence:[{id:'human',kind:'human',label:'人工补充',excerpt:'冲突必须在后端拒绝。'}],
    issues:[{id:'overlap',title:'并发冲突',question:'两个请求同时到达怎么办？',kind:'human',impact:'blocking',
      sources:[{id:'source',author:'验收',question:'两个请求同时到达怎么办？',criterion:'只新增一笔',evidenceIds:['human']}]}],
    plan:{summary:title,scope:['检查安排'],exclusions:[],userFlows:[],architecture:[],rollout:[],
      tasks:[{id:'T1',title:'预约冲突复验',stage:'验收',owner:'审查',objective:'检查后端约束',steps:[],
        dependsOn:[],state:'ready',issueIds:['overlap'],artifacts:[decisionPath],acceptance:[{procedure:decisionCase,expected:decisionExpected}]}]}};
  await writeFile(join(data,'meetings',decisionRoom+'.json'),JSON.stringify({root:workspaceRoot}));
  await writeFile(join(directory,'meetings',decisionRoom,'meeting.json'),JSON.stringify({
    id:decisionRoom,workspaceRoot,title,agenda:title,mode:'manual',host:{agentId:'codex'},revision:1,
    roles:isPmTrial ? [
      {name:'应用实现',positioning:'按规格完成小型项目',responsibility:'完成需求拆分后的工程实现',prompt:'隔离实现提示词',agentId:'codex',model:'meeting-unused-implement'},
      {name:'交付审查',positioning:'检查交付和边界',responsibility:'验证新实现的输出和依赖',prompt:'隔离审查提示词',agentId:'codex',model:'meeting-unused-review'}
    ] : [],
    status:'complete',round:2,messages:[],turns:[],updatedAt:at,report:'# 验收方案',
    reportOutcome:isPmTrial?'unresolved':'converged',focused:isPmTrial?{...review,outcome:'unresolved'}:review,
  }));
  const snapshot=JSON.stringify({mode:'confirmed',meetings:[{meetingId:decisionRoom,title,checkedAt:at,review}]},null,2)+'\n';
  await writeFile(join(directory,'runs',decisionRun,'meeting-handoff.json'),snapshot);
  const id='check-booking';
  await mkdir(join(data,'.project-runs'),{recursive:true});
  await writeFile(join(data,'.project-runs',decisionRun+'.json'),JSON.stringify({workspaceRoot,createdHere:true}));
  const created={type:'run.created',at,runId:decisionRun,run:{
    id:decisionRun,title,goal:title,summary:title,workspaceRoot,sourceMeetingId:decisionRoom,specVersion:'v1',stage:'execute',
    meetingHandoff:{hash:createHash('sha256').update(snapshot).digest('hex'),mode:'formal'},
    createdAt:at,frozenAt:at,nodeOrder:[id],nodes:{[id]:{...nodes.core,id,title:'预约冲突复验',deliverables:[{path:decisionPath}]}},
  }};
  await writeFile(join(directory,'runs',decisionRun,'events.jsonl'),JSON.stringify(created)+'\n');
}
await writeFile(join(data,'events.jsonl'),[
 ...(process.argv.includes('quality-monitor') || process.argv.includes('lop-motion') || isPmTrial ? fleetEvents : []),
 ...(process.argv.includes('after') ? [...archiveEvents,...comparisonEvents,...recoveryEvents] : []),
 {type:'run.created',at,runId:longId,run:{id:longId,title:'长链与跨层依赖验收',summary:'15 节点 · 30 条真实依赖',goal:'核验分层、主链和跨层依赖',specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:Object.keys(layeredNodes),nodes:layeredNodes}},
 ...['step1','step2','step3','step4'].map(nodeId=>({type:'node.completed',at,runId:longId,nodeId})),
 ...['step5','step6','step8'].map(nodeId=>({type:'node.failed',at,runId:longId,nodeId,reason:'隔离验收：并行分支失败样例'})),
 {type:'run.created',at,runId:denseId,run:{id:denseId,title:'密集并行任务验收',summary:'密集依赖',goal:'验证分层横向滚动和外侧绕行',specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:Object.keys(denseNodes),nodes:denseNodes}},
 {type:'run.created',at,runId:graphId,run:{id:graphId,title:'桌面视觉验收 · 并行任务与汇流',summary:'## 视觉测试专用摘要',goal:'验证并行走线、单向箭头和依赖汇流',specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:Object.keys(nodes),nodes}},
 ...Object.keys(nodes).map(nodeId=>({type:'node.completed',at,runId:graphId,nodeId})),
 {type:'run.completed',at,runId:graphId},
 {type:'run.created',at,runId:insightId,run:{id:insightId,title:'监控洞察 · 隔离测试',summary:'监控与用量',goal:'测试任务轴和上报覆盖',specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:Object.keys(nodes),nodes}},
 {type:'node.completed',at,runId:insightId,nodeId:'core'},
 {type:'node.started',at,runId:insightId,nodeId:'render'},
 {type:'run.created',at,runId:acceptanceId,run:{id:acceptanceId,title:'验收定位专项',summary:'隔离的验收阻塞',goal:'核对失败时的实际证据',specVersion:'v1',artifactGate:'nonempty-files-v1',stage:'execute',createdAt:at,nodeOrder:Object.keys(nodes),nodes}},
 {type:'node.failed',at,runId:acceptanceId,nodeId:'core',reason:'隔离测试：验收未通过',verification:{
   rule:'nonempty-files-v1',status:'failed',at,checks:[{path:'result.json',status:'failed',reason:'结果字段与约定不符。',field:'result',expected:220,actual:200}]}},
 {type:'run.created',at,runId:nodeEvidenceId,run:{id:nodeEvidenceId,title:'节点凭据验收',summary:'隔离的同毫秒调用',goal:'准确核对调用',specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:Object.keys(nodes),nodes}},

 {type:'run.created',at,runId:toolAuditRun,run:{id:toolAuditRun,title:'工具公开明细验收',summary:'公开上报和旧日志分离',goal:'核验安全操作信息',specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:['core','render'],nodes:{
   core:{...nodes.core,agentId:'workbuddy'},render:{...nodes.render,agentId:'codex'}}}},
 {type:'agent.usage',at,runId:toolAuditRun,record:{id:'public-tool-run',agentId:'workbuddy',nodeId:'core',title:'PowerShell 本机隔离测试',startedAt:at,finishedAt:at,status:'completed',outputBinding:'admission-v1'}},
 {type:'agent.usage',at,runId:toolAuditRun,record:{id:'public-tool-codex',agentId:'codex',nodeId:'render',title:'编译完成隔离测试',startedAt:at,finishedAt:at,status:'completed',outputBinding:'admission-v1'}},
 {type:'agent.output',at,runId:toolAuditRun,nodeId:'render',agentId:'codex',callId:'public-tool-codex',kind:'tool',chunk:'command_execution',toolName:'command_execution',toolCallId:'git-tool-fixture',toolPhase:'tool_completed',toolEvidence:{source:'codex',operation:'shell',command:'git status',durationMs:237,exitCode:0}},
 {type:'agent.output',at,runId:toolAuditRun,nodeId:'core',agentId:'workbuddy',callId:'public-tool-run',kind:'tool',chunk:'PowerShell',toolName:'PowerShell',toolCallId:'read-tool-fixture',toolPhase:'tool_started',toolEvidence:{source:'codebuddy',operation:'shell',command:'Get-Content'}},
 {type:'agent.output',at,runId:toolAuditRun,nodeId:'core',agentId:'workbuddy',callId:'public-tool-run',kind:'tool',chunk:'PowerShell',toolName:'PowerShell',toolCallId:'read-tool-fixture',toolPhase:'tool_completed',toolEvidence:{source:'codebuddy',operation:'shell',command:'Get-Content'}},
 {type:'agent.output',at,runId:toolAuditRun,nodeId:'core',agentId:'workbuddy',callId:'public-tool-old',kind:'tool',chunk:'OLDER_PRIVATE_MARKER_FIXTURE',toolName:'Bash',toolCallId:'old-tool-fixture',toolPhase:'tool_completed'},
 {type:'agent.usage',at,runId:nodeEvidenceId,record:{id:'tracked-core',agentId:'claude',nodeId:'core',title:'旧记录',startedAt:at,finishedAt:at,status:'completed'}},
 {type:'agent.usage',at,runId:nodeEvidenceId,record:{id:'tracked-render',agentId:'claude',nodeId:'render',title:'其他任务记录',startedAt:at,finishedAt:at,status:'completed'}},
 {type:'agent.usage',at,runId:nodeEvidenceId,record:{id:'bound-core-first',agentId:'claude',nodeId:'core',title:'第一次调用',attempt:1,startedAt:at,finishedAt:at,status:'failed',outputBinding:'admission-v1'}},
 {type:'agent.output',at,runId:nodeEvidenceId,nodeId:'core',agentId:'claude',callId:'bound-core-first',kind:'text',chunk:'仅第一次独立调用输出'},
 {type:'agent.usage',at,runId:nodeEvidenceId,record:{id:'bound-core-second',agentId:'claude',nodeId:'core',title:'第二次调用',attempt:1,startedAt:at,finishedAt:at,status:'completed',outputBinding:'admission-v1'}},
 {type:'agent.output',at,runId:nodeEvidenceId,nodeId:'core',agentId:'claude',callId:'bound-core-second',kind:'result',chunk:'仅第二次独立调用输出'},
 {type:'agent.output',at,runId:nodeEvidenceId,nodeId:'core',agentId:'claude',callId:'bound-core-second',kind:'thinking',chunk:'不应出现在公开调用证据里'},

 {type:'agent.usage',at,runId:insightId,record:{id:'tracked-core',agentId:'dsh-sdk',nodeId:'core',title:'带上报的完成调用',startedAt:at,finishedAt:at,status:'completed',source:'dsh-sdk',tokens:{input:1280,output:20,total:1300,cacheRead:400}}},
 {type:'agent.usage',at,runId:insightId,record:{id:'tracked-render',agentId:'claude',nodeId:'render',title:'尚未上报的运行调用',startedAt:at,status:'pending'}}, {type:'run.created',at,runId:historyId,run:{id:historyId,title:'历史调用 · 隔离测试',summary:'历史分页',goal:'验证早期记录',specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:Object.keys(nodes),nodes}},
 {type:'run.created',at,runId:mixId,run:{id:mixId,title:'用量比例专项',summary:'仅使用完整上报',goal:'核对有凭据的输入输出比例',specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:Object.keys(nodes),nodes}},
 {type:'agent.usage',at,runId:mixId,record:{id:'mix-known',agentId:'claude',nodeId:'core',title:'完整用量',startedAt:at,finishedAt:at,status:'completed',tokens:{input:900,output:300,total:1200,cacheRead:200}}},
 {type:'agent.usage',at,runId:historyId,record:{id:'old-failure',agentId:'archived-provider',nodeId:'core',title:'较早失败调用',startedAt:at,finishedAt:at,status:'failed',tokens:{total:7}}},
 ...Array.from({length:400},(_,i)=>({type:'agent.usage',at,runId:historyId,record:{id:'recent-'+i,agentId:'claude',nodeId:'render',title:'近期调用 '+i,startedAt:at,finishedAt:at,status:'completed',tokens:{total:1}}})),
].map(event=>JSON.stringify(event)+'\n').join(''));

const reviewId = 'run-desktop-review-retry';
const reviewRevision = 'c4dcae71-a131-4c63-8f57-3411b86f2ad5';
const partialReviewId = 'run-desktop-review-partial';
const partialReviewRevision = 'c4dcae71-a131-4c63-8f57-3411b86f2ad6';
const evidenceRoom = 'meeting-a0000000-0000-4000-8000-000000000001';
if (process.argv.includes('after')) {
  const root = await realpath(project);
  const reviewDir = join(root,'.workflow-orchestrator','runs',reviewId);
  await mkdir(reviewDir,{recursive:true});
  await mkdir(join(data,'.project-runs'),{recursive:true});

  if (process.env.WORKFLOW_READONLY_MEETING_ONLY !== '1') {
    const fixtureRoot=join(temp,'published-review');
    await mkdir(fixtureRoot);
    const previewRoot=await realpath(fixtureRoot);
    const gitEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
    const git=(...args)=>execFileSync('git',['-c','commit.gpgSign=false','-c','user.name=Local preview test','-c','user.email=local-preview@example.test',...args],{
      cwd:previewRoot,encoding:'utf8',windowsHide:true,timeout:10_000,
      env:{...gitEnv,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(previewRoot,'unused-git-config'),GIT_TERMINAL_PROMPT:'0'}
    }).trim();
    git('init','-q','--template=');
    const files=[{path:'index.html',content:previewCopy},{path:'layout.css',content:previewCss}];
    for (const file of [...files,{path:'outside-delivery.txt',content:'未列入交付的测试文字'}])
      await writeFile(join(previewRoot,file.path),file.content,'utf8');
    git('add','--','index.html','layout.css','outside-delivery.txt');
    git('commit','-qm','Published UI fixture');
    previewCommit=git('rev-parse','HEAD');
    git('update-ref','refs/orchestrator/published/'+previewRun+'/'+previewNode+'/commit',previewCommit);
    await writeFile(join(previewRoot,'index.html'),'<h1>只在工作树里的未发布文字</h1>','utf8');
    const dir=join(previewRoot,'.workflow-orchestrator','runs',previewRun);
    await mkdir(dir,{recursive:true});
    await writeFile(join(data,'.project-runs',previewRun+'.json'),JSON.stringify({workspaceRoot:previewRoot,createdHere:true}));
    await writeFile(join(dir,'events.jsonl'),[
      {type:'run.created',at,runId:previewRun,run:{id:previewRun,title:'本地网页成果 · 发布快照',summary:'验收固定版本',goal:'浏览已发布源码并实机显示静态页面',specVersion:'v1',frozenAt:at,stage:'execute',createdAt:at,workspaceRoot:previewRoot,
        nodeOrder:[previewNode],nodes:{[previewNode]:{...nodes.core,id:previewNode,title:'巡点 · 可核对网页',dependsOn:[],files:files.map(file=>file.path),deliverables:files.map(({path})=>({path}))}}}},
      {type:'node.started',at,runId:previewRun,nodeId:previewNode},
      {type:'node.completed',at,runId:previewRun,nodeId:previewNode,publishedCommit:previewCommit,
        delivery:{revision:previewRevision,files:files.map(file=>({path:file.path,bytes:Buffer.byteLength(file.content)})),fileCount:files.length,removed:[]}},
      {type:'run.completed',at,runId:previewRun}
    ].map(entry=>JSON.stringify(entry)+'\n').join(''));
  }
  await writeFile(join(data,'.project-runs',offlineId+'.json'),JSON.stringify({workspaceRoot:offlineWorkspace,createdHere:true}));
  await writeFile(join(data,'.project-runs',reviewId+'.json'),JSON.stringify({workspaceRoot:root,createdHere:true}));
  await writeFile(join(reviewDir,'events.jsonl'),[
    {type:'run.created',at,runId:reviewId,run:{id:reviewId,title:'重试核对 · 隔离测试',goal:'只创建离线公告',summary:'保存草案',specVersion:'v1',stage:'decompose',createdAt:at,workspaceRoot:root,nodeOrder:[],nodes:{},reviewPlan:true}},
    {type:'plan.drafted',at,runId:reviewId,revision:reviewRevision},
  ].map(event=>JSON.stringify(event)+'\n').join(''));
  await writeFile(join(reviewDir,'plan-draft.json'),JSON.stringify({
    revision:reviewRevision,attempts:1,verification:{status:'unavailable',summary:'等待公开进展超时。',agentId:'codex',findings:[]},
    dag:{title:'离线公告',summary:'保存草案',specVersion:'v1',nodes:[
      {id:'implement',type:'implement',title:'实现离线公告',description:'本地保存公告标题和正文',agentId:'codex',dependsOn:[],files:['index.html'],acceptance:['保存后可以查看公告'],maxAttempts:2},
    ]},
  }));
  const partialDir = join(root,'.workflow-orchestrator','runs',partialReviewId);
  await mkdir(partialDir,{recursive:true});
  await writeFile(join(data,'.project-runs',partialReviewId+'.json'),JSON.stringify({workspaceRoot:root,createdHere:true}));
  await writeFile(join(partialDir,'events.jsonl'),[
    {type:'run.created',at,runId:partialReviewId,run:{id:partialReviewId,title:'草案核对覆盖 · 隔离测试',goal:'发布离线公告',summary:'部分核对',specVersion:'v1',stage:'decompose',createdAt:at,workspaceRoot:root,nodeOrder:[],nodes:{},reviewPlan:true}},
    {type:'plan.drafted',at,runId:partialReviewId,revision:partialReviewRevision},
  ].map(event=>JSON.stringify(event)+'\n').join(''));
  await writeFile(join(partialDir,'plan-draft.json'),JSON.stringify({
    revision:partialReviewRevision,attempts:1,verification:{status:'partial',summary:'模拟预算节录',agentId:'codex',findings:[],
      coverage:{includedNodeIds:['index'],omittedNodeIds:['assets'],excerpt:true,inputSha256:'a'.repeat(64)}},
    dag:{title:'离线公告',summary:'覆盖夹具',specVersion:'v1',nodes:[
      {id:'index',type:'implement',title:'建立公告页面',description:'本地页面',agentId:'codex',dependsOn:[],files:['index.html'],acceptance:['页面可见'],maxAttempts:2},
      {id:'assets',type:'implement',title:'校验离线素材',description:'独立检查素材',agentId:'codex',dependsOn:[],files:['readme.md'],acceptance:['素材可读'],maxAttempts:2},
    ]},
  }));
  const meetingTarget = process.env.WORKFLOW_READONLY_MEETING_ONLY === '1' ? join(temp,'preview-only-project') : root;
  await mkdir(meetingTarget,{recursive:true});
  const meetingRoot = await realpath(meetingTarget);
  const recordDir = join(meetingRoot,'.workflow-orchestrator','meetings',evidenceRoom);
  await mkdir(recordDir,{recursive:true});
  await mkdir(join(data,'meetings'),{recursive:true});
  const issues = Array.from({length:4},(_,i)=>({id:'issue'+i,title:'争议 '+(i+1),question:'是否纳入当前范围？',kind:'human',impact:'blocking',
    sources:[{id:'finding'+i,author:'审查员',question:'限定离线验收范围',criterion:'断网后仍能读取已保存项目',evidenceIds:i===0?['human']:[]}]}));
  await writeFile(join(data,'meetings',evidenceRoom+'.json'),JSON.stringify({root:meetingRoot}));
  await writeFile(join(recordDir,'meeting.json'),JSON.stringify({
    id:evidenceRoom,workspaceRoot:meetingRoot,title:'会议依据专项验收',agenda:'应用设计测试议题',mode:'manual',host:{agentId:'codex'},
    roles:[],revision:1,status:'paused',round:2,messages:[],turns:[],updatedAt:at,
    focused:{revision:1,number:2,phase:'issues',reviewers:[],reviews:[],checks:[],warnings:[],issues,investigations:[],
      evidence:[{id:'agenda',kind:'agenda',label:'会议议题',excerpt:'应用设计测试议题'},{id:'human',kind:'human',label:'人工补充',excerpt:'用户补充：只验证离线读取。'}]},
    adjudications:[{id:'batch1',round:2,reason:'复核示例',createdAt:at,questions:[
      {id:'prompt1',title:'离线验收',question:'是否支持离线读取？',sourceIds:['finding0'],evidenceIds:['agenda']},
    ]}],
  }));
}

if (process.argv.includes('pm-only') || isPmTrial) {
  await writeFile(join(data,'agent-settings.json'),JSON.stringify({enabled:{qwen:true}}));
}

const e = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
  ...(process.argv[3]==='run-preview-live' ? ['--disable-backgrounding-occluded-windows'] : [])], {
  cwd: dirname(exe), windowsHide: true, stdio: 'ignore',
  env: {...process.env, AGENT_DATA_DIR:data, AGENT_TARGET_DIR:project, AGENT_RUNNER:'mock', AGENT_WORKSPACE:process.env.WORKFLOW_READONLY_MEETING_ONLY === '1' ? 'git' : 'temp'}
});
let ws; let browserServer;
const until = async (op, label, timeout = 18000) => {
  const deadline = Date.now() + timeout; let err;
  do { try { const value = await op(); if(value) return value; } catch (nested) {err=nested;} await sleep(125); }
  while(Date.now() < deadline);
  throw Error(label + (err ? ': '+err.message : ''));
};
try {
  const running = await until(async () => JSON.parse(await readFile(join(data,'running.json'),'utf8')), 'desktop backend did not start');
  browserServer = running.pid;
  assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const base = running.url;
  if (process.env.WORKFLOW_READONLY_MEETING_ONLY === '1') {
    const gitDir = join(temp,'preview-only-project','.git');
    const assertUntouched = async () => assert.rejects(lstat(gitDir),{code:'ENOENT'},'meeting preview created a Git repository');
    await assertUntouched();
    const before = await (await fetch(base+'/api/runs')).text();
    const previewUrl = base+'/api/meetings/'+evidenceRoom+'/draft-preview';
    for (let i=0;i<2;i++) {
      const response = await fetch(previewUrl);
      assert.equal(response.status,200,await response.clone().text());
      assert.equal(typeof (await response.json()).token,'string');
      await assertUntouched();
    }
    assert.equal(await (await fetch(base+'/api/runs')).text(),before,'meeting preview created a runtime record');
    console.log('UI_PAGE_OK meeting-preview-read-only-git');
  } else {
  const debug = await until(async () => (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\s+/)[0], 'desktop DevTools did not start');
  assert.match(debug, /^\d+$/);
  const tabs = await until(async () => (await (await fetch('http://127.0.0.1:'+debug+'/json/list')).json()).find(x=>x.type==='page'&&x.url.startsWith(base)), 'window did not open');
  ws = new WebSocket(tabs.webSocketDebuggerUrl);
  await new Promise((ok, bad) => {ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',bad,{once:true});});
  let id=0; const tasks=new Map(); const errors=[];
  ws.addEventListener('message',event=>{const msg=JSON.parse(event.data);if(msg.id&&tasks.has(msg.id)){const pair=tasks.get(msg.id);tasks.delete(msg.id);msg.error?pair[1](Error(msg.error.message)):pair[0](msg.result);} if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.text);});
  const cdp=(method,params={})=>new Promise((ok,bad)=>{const n=++id;tasks.set(n,[ok,bad]);ws.send(JSON.stringify({id:n,method,params}));});
  await cdp('Runtime.enable'); await cdp('Page.enable');
  if(process.argv.includes('ui-inventory')) await cdp('Emulation.setFocusEmulationEnabled',{enabled:true});
  const evaluate=async(expression)=>{const x=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(x.exceptionDetails)throw Error(x.exceptionDetails.exception?.description??x.exceptionDetails.text);return x.result.value;};
  const click=async(selector)=>await evaluate('(()=>{const x=document.querySelector('+JSON.stringify(selector)+');if(!x)return false;x.click();return true;})()');
  const has=(selector)=>evaluate('Boolean(document.querySelector('+JSON.stringify(selector)+'))');
  const lopTrigger='[data-lop-pet] [data-lop-trigger]';
  const lopGuideEntry='[data-lop-panel] [data-lop-jump="guide"]';
  const openLopGuide=async()=>{
    if(!await has(lopGuideEntry)) assert(await click(lopTrigger),'bottom-right Lop missing');
    await until(()=>has(lopGuideEntry),'bottom-right Lop did not offer the operation manual');
    assert(await click(lopGuideEntry));
    await until(()=>has('dialog[data-dot-guide][open]'),'Lop operation manual did not open');
  };
  const oneLop=()=>evaluate('document.querySelectorAll("[data-lop-trigger]").length===1 && !document.querySelector(".studio-topbar [data-dot-trigger],.run-header-actions .workspace-companion")');
  const hasText=(str)=>evaluate('document.body.innerText.includes('+JSON.stringify(str)+')');
  const viewport=async(width,height=910)=>cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const screenshot=async()=>{if(!process.argv[4])return; const pic=await cdp('Page.captureScreenshot',{format:'jpeg',quality:78});await writeFile(process.argv[4],Buffer.from(pic.data,'base64'));};
  const noOverflow=()=>evaluate('document.documentElement.scrollWidth <= window.innerWidth + 2');
  const unnamedButtons=async()=>{
    // Chromium computes accessible names, including aria-labelledby, SVG, and native names.
    const {nodes}=await cdp('Accessibility.getFullAXTree');
    const buttons=nodes.filter(node=>!node.ignored&&node.role?.value==='button');
    const missing=buttons.filter(node=>!String(node.name?.value||'').trim());
    const descriptors=await Promise.all(missing.slice(0,8).map(async item=>{
      if(!item.backendDOMNodeId)return 'unknown';
      const {node}=await cdp('DOM.describeNode',{backendNodeId:item.backendDOMNodeId});
      const attrs=Object.fromEntries(Array.from({length:(node.attributes??[]).length/2},(_,i)=>node.attributes.slice(i*2,i*2+2)));
      return {tag:node.localName,class:attrs.class?.split(' ').slice(0,4).join(' ')};
    }));
    return {buttons:buttons.length,missing:missing.length,descriptors};
  };
  const recordAx=async(name)=>{
    if(!process.argv.includes('ui-inventory'))return;
    const result=await unnamedButtons();
    console.log('UI_AX_INVENTORY',name,JSON.stringify(result));
    assert.equal(result.missing,0,'Chromium exposed a button without a name: '+name);
  };
  await until(()=>has('main#workspace-content'),'app did not render');
  const verifyPmEntry = async (runId) => {
    await cdp('Page.navigate',{url:base+'/runs/'+runId+'?view=monitor'});
    await evaluate('(()=>{const original=window.fetch;window.__memberHistoryWrites=0;window.fetch=async(...args)=>{if(new URL(String(args[0]),location.href).pathname.startsWith('+JSON.stringify('/api/runs/'+runId)+')&&(args[1]?.method??"GET")!=="GET")window.__memberHistoryWrites++;return original(...args);};})()');
    const agentButton = '.relay-contact-open, .monitor-agent-top';
    await until(()=>has(agentButton),'Agent monitoring entry missing');
    assert(await click(agentButton));
    const channel = 'dialog[data-member-chat][open]';
    await until(()=>has(channel+' [data-member-channel]'),'read-only Agent history missing');
    assert(!await has(channel+' textarea'),'Agent history opened a second user composer');
    const runState=await (await fetch(base+'/api/runs/'+runId)).json();
    if(runState.status==='completed'){
      assert(!await has(channel+' [data-discuss-with-pm]'),'sealed member history offered an edit path');
      assert(await click(channel+' [aria-label="关闭工作记录"]'));
      await until(async()=>!await has(channel),'sealed history did not close');
      assert(!await has('[data-flow-dialogue]'),'sealed history opened a mutating PM composer');
      assert.equal(await evaluate('window.__memberHistoryWrites'),0,'sealed history performed a direct write');
      assert.notEqual(runId,longId,'active feedback fixture unexpectedly sealed');
      return verifyPmEntry(longId);
    }
    const selected=await evaluate('document.querySelector('+JSON.stringify(channel+' [data-member-channel]')+')?.getAttribute("data-member-channel")');
    assert(await click(channel+' [data-discuss-with-pm]'),'Agent history could not hand the question to PM');
    const composer='[data-flow-dialogue] textarea';
    await until(()=>has(composer),'PM composer did not open');
    assert(await has('[data-flow-dialogue] [aria-label="发送给编排器"]'));
    assert(!await has('[data-flow-dialogue-role]'),'PM dialog exposes a worker recipient switch');
    assert(!await has(channel),'Agent history modal remained open under PM dialog');
    assert(selected?.startsWith('node:'),'active member did not select an actual task');
    assert(await has('[data-pm-task="'+selected.slice(5)+'"]'),'Agent history dropped the exact task context');
    assert(await evaluate('document.querySelector("[data-flow-dialogue] textarea").value === ""'),'opening PM created a user message draft');
    assert.equal(await evaluate('window.__memberHistoryWrites'),0,'opening PM from active history sent a direct command');
  };
  if (process.argv.includes('pm-dialogue')) {
    for (const width of [1360,920]) {
      await viewport(width,780);
      await verifyPmEntry(graphId);
    }
    await cdp('Page.navigate',{url:base+'/runs/'+graphId+'?view=graph&node=core'});
    const drawer='[role="dialog"]:has([aria-label="关闭节点详情"])';
    await until(()=>has(drawer),'sealed node drawer did not open');
    assert(!await has(drawer+' [data-discuss-with-pm]'),'sealed node drawer offered an edit path');
    assert(!await has(drawer+' textarea'),'sealed node drawer still accepts direct messages');
    assert(await click(drawer+' [aria-label="关闭节点详情"]'));
    await cdp('Page.navigate',{url:base+'/runs/'+longId+'?view=graph&node=step5'});
    await until(()=>has(drawer+' [data-discuss-with-pm]'),'active failed node drawer did not offer PM feedback');
    assert(!await has(drawer+' textarea'),'active node drawer still accepts direct messages');
    await evaluate('(()=>{const original=window.fetch;window.__drawerWrites=0;window.fetch=async(...args)=>{if(new URL(String(args[0]),location.href).pathname.startsWith('+JSON.stringify('/api/runs/'+longId)+')&&(args[1]?.method??"GET")!=="GET")window.__drawerWrites++;return original(...args);};})()');
    assert(await click(drawer+' [data-discuss-with-pm]'),'active node drawer did not route questions to PM');
    await until(()=>has('[data-flow-dialogue] [aria-label="发送给编排器"]'),'node drawer did not open the PM composer');
    assert(await has('[data-pm-task=step5]'),'node drawer dropped the exact task ID');
    assert.equal(await evaluate('window.__drawerWrites'),0,'opening PM from node detail sent a command');
    assert.deepEqual(errors,[]);
    await cdp('Page.close');
    await until(()=>e.exitCode!==null,'isolated desktop did not exit normally');
    browserServer=undefined;
    console.log('DESKTOP_PM_DIALOGUE_OK 1360/920px; Agent history stays read-only; monitor and node links route to PM');
  } else if (process.argv[3]==='run-preview-live') {
    await cdp('Page.bringToFront');
    await cdp('Emulation.setFocusEmulationEnabled',{enabled:true});
    const route=base+'/api/runs/'+liveRun+'/app-runtime';
    const status=async()=>{const response=await fetch(route); assert.equal(response.status,200,await response.clone().text()); return response.json();};
    const state=async(name,timeout)=>until(async()=>{const result=await status(); assert(!(name==='running'&&result.state==='failed'),JSON.stringify(result)); return result.state===name&&result;},'runtime did not become '+name,timeout);
    const start='[data-preview-action="start"]', restart='[data-preview-action="restart"]', stop='[data-preview-action="stop"]';
    const frame='iframe[data-live-preview]', confirm='dialog[open] button[name="confirm-preview"]';
    const noFrame=async()=>assert(!await has(frame),'iframe mounted without a live session');
    const openReal=async(session)=>{
      const url=new URL(session.url);
      assert.equal(url.hostname,'127.0.0.1');
      assert.notEqual(url.port,new URL(base).port);
      const html=await(await fetch(url)).text();
      if(liveFullstack){
        assert.match(html,/assets\/.+\.js/,'desktop did not serve a real Vite build');
        assert.deepEqual(await(await fetch(new URL('api/counter',url))).json(),{count:1},'FastAPI was not alive');
      }else assert.equal(html,liveHtml,'preview did not serve the pinned ZIP contents');
      await cdp('Page.bringToFront');
      try {
        await until(()=>evaluate('document.querySelector('+JSON.stringify(frame)+')?.src === '+JSON.stringify(session.url)),
          'desktop did not load verified session URL');
      } catch(error) {
        const receipt=await evaluate('JSON.stringify({hidden:document.hidden, state:document.querySelector("[data-app-state]")?.dataset.appState, url:document.querySelector("iframe[data-live-preview]")?.src})');
        throw Error(error.message+' '+receipt);
      }
      await until(()=>evaluate('document.querySelector('+JSON.stringify(frame)+')?.contentDocument===null'),
        'preview origin not separated');
    };
    const verifyClick=async(url)=>{
      const frameId=await until(async()=>{
        const {frameTree}=await cdp('Page.getFrameTree');
        return frameTree.childFrames?.find(({frame:f})=>f.url===url)?.frame.id;
      },'Chromium did not load the actual frame');
      const {executionContextId}=await cdp('Page.createIsolatedWorld',{frameId,worldName:'test-application'});
      const inside=async(expression)=>(await cdp('Runtime.evaluate',{expression,contextId:executionContextId,returnByValue:true})).result.value;
      await until(()=>inside('document.querySelector("#count")?.value==="0"'),'counter did not start at 0');
      if(liveFullstack) await until(()=>inside('document.documentElement.dataset.fixture==="ready"'),'Vite module script did not run in iframe');
      // Dispatch an actual pointer event only after the target is exposed through
      // the scroll container, not during a CSS smooth scroll animation.
      await evaluate('document.querySelector('+JSON.stringify(frame)+').scrollIntoView({block:"center",behavior:"instant"})');
      const point=await inside('(()=>{const r=document.querySelector("#increment").getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()');
      const offset=await evaluate('(()=>{const f=document.querySelector('+JSON.stringify(frame)+'),r=f.getBoundingClientRect();return [r.x+f.clientLeft,r.y+f.clientTop]})()');
      const [x,y]=point.map((v,i)=>v+offset[i]);
      await until(()=>evaluate('document.elementFromPoint('+x+','+y+')?.matches('+JSON.stringify(frame)+')'),'iframe target not exposed for native pointer');
      await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
      await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
      try {
        await until(()=>inside('document.querySelector("#count")?.value==="1"'),'native pointer event did not run the delivered JavaScript');
      } catch(error) {
        const receipt=await inside('JSON.stringify({clicked:document.querySelector("#count")?.dataset.clicked,response:document.querySelector("#count")?.dataset.response})');
        throw Error(error.message+' '+receipt);
      }
    };
    const gone=async(url)=>await until(async()=>{try{await fetch(url);return false;}catch{return true;}},'prior preview listener still active');
    try {
      await viewport(1160,820);
      await cdp('Page.navigate',{url:base+'/preview?runId='+liveRun});
      await until(()=>has(start),'real fixture did not become launchable');
      const draft=await state('idle');
      assert.equal(draft.kind,liveFullstack?'fullstack':'static'); assert.equal(draft.commit,liveCommit);
      assert.equal(draft.revision,liveRevision); assert.deepEqual(draft.blockers,[]); await noFrame();
      const expectDiagnostics=process.env.WORKFLOW_RUNTIME_EXPECT_DIAGNOSTICS==='1';
      if(expectDiagnostics || draft.environment){
        assert(draft.environment,'candidate did not report real environment diagnostics');
        assert.match(draft.environment.platform,/^win(dows|32)$/i);
        const tools=liveFullstack?['node','npm','python']:['static'];
        assert.deepEqual(draft.environment.tools.map(({id})=>id).sort(),tools.slice().sort());
        for(const tool of draft.environment.tools){
          assert.equal(tool.status,'ready');
          const rendered='[aria-label="本机环境探测"] [data-tool="'+tool.id+'"][data-tool-state="ready"]';
          await until(()=>has(rendered),'detected tool not presented in desktop UI: '+tool.id);
          if(tool.id!=='static') {
            assert.match(tool.version,/^\d+\.\d+\.\d+$/);
            assert(await evaluate('document.querySelector('+JSON.stringify(rendered+' code')+')?.textContent === '+JSON.stringify(tool.version)),
              'desktop did not show verified version of '+tool.id);
          }
        }
        const stage='[aria-label="运行检查阶段"] li';
        assert.deepEqual(await evaluate('[...document.querySelectorAll('+JSON.stringify(stage)+')].map(x=>x.dataset.stage)'),['ready','waiting','waiting']);
        console.log('DESKTOP_RUNTIME_ENV_OK',draft.environment.platform,JSON.stringify(draft.environment.tools.map(({id,version,status})=>({id,version,status}))));
      }
      assert(await click(start));
      await until(()=>has(confirm),'explicit start consent dialog missing');
      await state('idle'); await noFrame();
      assert(await click(confirm));
      const first=await state('running',liveFullstack?360_000:18_000);
      await openReal(first);
      await until(()=>has('[data-preview-console] [data-stream]'),'launch log not rendered in desktop');
      await verifyClick(first.url);
      if(expectDiagnostics || draft.environment){
        const stage='[aria-label="运行检查阶段"] li';
        assert.deepEqual(await evaluate('[...document.querySelectorAll('+JSON.stringify(stage)+')].map(x=>x.dataset.stage)'),['ready','ready','ready']);
      }
      await viewport(920,720);
      assert(await noOverflow(),'desktop preview overflows at 920px');
      let final=first;
      if(!liveFullstack){
        assert(await click(restart));
        await until(()=>has(confirm),'explicit restart consent dialog missing');
        assert(await click(confirm));
        const second=await until(async()=>{const s=await status();return s.state==='running'&&s.sessionId!==first.sessionId&&s;},'restart did not create a fresh session');
        await openReal(second);
        await gone(first.url);
        await verifyClick(second.url);
        final=second;
      }else if(process.argv[4]){
        const pic=await cdp('Page.captureScreenshot',{format:'jpeg',quality:85});
        await writeFile(process.argv[4],Buffer.from(pic.data,'base64'));
      }
      assert(await click(stop));
      await state('stopped');
      await until(async()=>!await has(frame),'iframe remained mounted after stop');
      await gone(final.url);
      assert.deepEqual(errors,[]);
    } finally {
      // Stop the fixture before closing Electron even if an assertion fails.
      const current=await status().catch(()=>undefined);
      if(current?.sessionId && ['starting','running','stopping'].includes(current.state)){
        await fetch(route+'/stop',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({sessionId:current.sessionId}),signal:AbortSignal.timeout(20_000)}).catch(()=>{});
      }
    }
    await cdp('Page.close');
    await until(()=>e.exitCode!==null,'isolated desktop did not exit normally');
    browserServer=undefined;
    console.log(liveFullstack?'DESKTOP_FULLSTACK_PREVIEW_OK installed npm+pip, produced Vite assets, real FastAPI request via iframe click, console and stop':
      'DESKTOP_RUN_PREVIEW_LIVE_OK approved pinned ZIP, real iframe pointer interaction, logs, restart and stop at 1160/920px');
  } else if (process.argv.includes('role-icons') || process.argv.includes('lop-expression')) {
    const catalogue=await(await fetch(base+'/api/agents')).json();
    const agentId=(Array.isArray(catalogue)?catalogue:catalogue.agents??[])[0]?.id;
    assert(agentId,'isolated mock agent catalogue empty');
    const professionalNames=['产品策略负责人','桌面交互设计负责人','桌面客户端技术负责人','内容生态与社区运营负责人','商业化与增长负责人','风险与反方评审官'];
    const stateNames=['排队成员','失败成员'];
    const roles=[...professionalNames,...stateNames].map(name=>({agentId,name,responsibility:'视觉核验',prompt:'核验反馈状态'}));
    const response=await fetch(base+'/api/meetings',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({workspaceRoot:project,title:'会议角色图标验收',agenda:'核对角色、回执和视口布局',mode:'manual',host:{agentId},roles})});
    assert(response.ok,await response.clone().text());
    const room=await response.json(), route='/api/meetings/'+room.id;
    const call=(lane,i,status,extra={})=>({id:'role-mark-'+i,runId:room.id,runTitle:'会议角色图标验收',role:'meeting',
      lane,agentId,title:lane==='复核成员'?'独立评审':'讨论样例',description:'',startedAt:at,status,
      ...(status==='running'?{}:{finishedAt:at}),...extra});
    const turns=[call('主持人',0,'completed',{speakerKind:'host'}),...professionalNames.map((lane,i)=>call(lane,i+1,'completed')),
      call(stateNames[0],7,'running',{queue:{queuedAt:at,reason:'model'}}),
      call(stateNames[1],8,'failed')];
    const activeTurns=turns.map((turn,i)=>i<7?{...turn,finishedAt:undefined,status:'running',
      title:i===6?'关键争议核查 · 视觉检查':'定向发言 · 视觉检查'}:turn);
    const source='(()=>{const original=window.fetch;window.fetch=async(...args)=>{const result=await original(...args);'+
      'if(!result.ok||new URL(String(args[0]),location.href).pathname!=='+JSON.stringify(route)+')return result;'+
      'const meeting=await result.json();const active=new URLSearchParams(location.search).has("roleFixture");'+
      'const turns=active?'+JSON.stringify(activeTurns)+':'+JSON.stringify(turns)+';'+
      'return new Response(JSON.stringify({...meeting,status:"running",roles:active?[...meeting.roles].reverse():meeting.roles,turns}),'+
      '{headers:{"Content-Type":"application/json"}})}})()';
    await cdp('Page.addScriptToEvaluateOnNewDocument',{source});
    const inspect=()=>evaluate(`(()=>{
      const root=document.querySelector('.meeting-side[aria-label="成员与工作状态"]');
      return [...root.querySelectorAll('.meeting-member')].map(card=>{
        const wrap=card.querySelector('[data-member-role]'),svg=wrap?.querySelector('.meeting-role-icon'),
          status=card.querySelector('[data-member-state]'),button=card.querySelector('.meeting-seat-select'),
          title=card.querySelector('.meeting-seat-identity strong'),b=button.getBoundingClientRect(),r=svg?.getBoundingClientRect();
        return {kind:wrap?.dataset.memberRole,state:status?.dataset.memberState,label:status?.innerText,title:title?.innerText,
          glyph:svg?.innerHTML,size:r&&[r.width,r.height],hidden:wrap?.getAttribute('aria-hidden')==='true'&&svg?.getAttribute('focusable')==='false',
          isStatic:!!svg&&!svg.getAnimations({subtree:true}).length,
          fits:!!r&&r.left>=b.left&&r.right<=title.getBoundingClientRect().left+1&&r.top>=b.top&&r.bottom<=b.bottom,
          hasFace:!!card.querySelector('.agent-mood, [data-lop-outline], .meeting-lop-avatar, .lop-mouth'),
          receipt:!!card.querySelector('.meeting-seat-client')&&!!card.querySelector('.meeting-seat-model')&&!!card.querySelector('details > summary')};
      });
    })()`);
    const assertMarks=rows=>assert(rows.every(x=>!x.hasFace&&x.hidden&&x.isStatic&&x.fits&&x.receipt&&x.title&&x.label&&x.glyph&&x.size.every(v=>v>=16&&v<=20&&Math.abs(v-rows[0].size[0])<.3)),JSON.stringify(rows));
    await viewport(1440,940);
    await cdp('Page.navigate',{url:base+'/meetings/'+room.id+'?tab=roles'});
    await until(()=>has('.meeting-member [data-member-state=queued]'),'queue receipt missing');
    const normal=await inspect(); assertMarks(normal);
    const kinds=['host','product','design','engineering','community','growth','risk','general','general'];
    assert.deepEqual(normal.map(x=>x.kind),kinds);
    assert.deepEqual(normal.map(x=>x.state),[...Array(7).fill('completed'),'queued','failed']);
    const specialist=normal.slice(0,7);
    assert(specialist.every(x=>x.label==='已返回'));
    assert.equal(normal[7].label,'等待模型名额'); assert.equal(normal[8].label,'调用失败');
    assert.equal(new Set(normal.map(x=>x.glyph)).size,8,'seven distinct roles plus one neutral fallback');
    assert.equal(normal[7].glyph,normal[8].glyph,'unknown roles should not infer a profession from state');
    assert(await has('[data-lop-pet] [data-lop-trigger] [data-lop-outline]'),'global companion should remain in its dock');
    const snapshot=process.env.WORKFLOW_ROSTER_SNAPSHOT || process.env.WORKFLOW_LOP_SNAPSHOT;
    if(snapshot) {
      await evaluate('document.querySelector(".meeting-member").scrollIntoView({block:"center",behavior:"instant"})');
      const image=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      await writeFile(snapshot,Buffer.from(image.data,'base64'));
    }
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    for(const width of [920,390]){
      await viewport(width,860);
      await evaluate('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))');
      const rows=await inspect(); assertMarks(rows);
      assert.deepEqual(rows.map(x=>[x.glyph,x.size]),normal.map(x=>[x.glyph,x.size]),'resize should not swap/shrink role glyphs');
      assert(await evaluate('document.querySelector(".meeting-roster-list").getBoundingClientRect().width<=innerWidth+1'),'roster exceeds viewport');
    }
    await viewport(920,860);
    assert(await noOverflow(),'compact roster caused page overflow');
    await cdp('Page.navigate',{url:base+'/meetings/'+room.id+'?tab=roles&roleFixture=active'});
    await until(()=>has('.meeting-member:has([data-member-role=risk]) [data-member-state=reviewing]'),'risk review receipt missing');
    const working=(await inspect()).filter(x=>x.kind!=='general'); assertMarks(working);
    assert.deepEqual(working.map(x=>x.kind),['host',...kinds.slice(1,7).reverse()]);
    for(const role of working){
      const prior=specialist.find(x=>x.kind===role.kind);
      assert.deepEqual([role.glyph,role.size],[prior.glyph,prior.size],'static identity changed across role order or activity');
      assert(['running','reviewing'].includes(role.state)); assert.notEqual(role.label,prior.label);
    }
    const disclosure='.meeting-member details';
    assert(await evaluate('(()=>{const summary=document.querySelector(".meeting-member summary");summary.focus();return summary===document.activeElement})()'),'native summary is not keyboard focusable');
    const wasOpen=await has(disclosure+'[open]');
    await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',text:' ',windowsVirtualKeyCode:32});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
    await until(async()=>await has(disclosure+'[open]')!==wasOpen,'native task disclosure did not toggle with Space');
    await cdp('Page.close');
    await until(()=>e.exitCode!==null,'isolated desktop did not exit normally');
    browserServer=undefined;
    console.log('DESKTOP_ROLE_ICONS_OK 1440/920/390, static semantic icons, queued/failed/reviewing, receipts, keyboard and global companion');
  } else if (process.argv.includes('lop-motion')) {
    const rail='.collaboration-progress[role=progressbar][aria-label="已完成任务"]';
    await viewport(1160,820);
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    // Keep the installed renderer, local server and SSE client real. Change only
    // this fixture’s read-only status payload to inspect exact animation frames.
    await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
      const nativeFetch=window.fetch;
      const sockets=new Set();
      const NativeSource=window.EventSource;
      const fixture=${JSON.stringify(fleetRun)};
      let count=4;
      const gate=new Promise(resolve=>{window.releaseLopFixture=resolve});
      window.EventSource=class extends NativeSource {
        constructor(...args){super(...args);sockets.add(this)}
        close(){sockets.delete(this);super.close()}
      };
      window.advanceLop=n=>{
        count=n;
        const data=JSON.stringify({runId:fixture, raw:{type:'node.completed',runId:fixture,nodeId:'fleet-'+(n-1)}});
        for(const source of sockets) source.dispatchEvent(new MessageEvent('message',{data}));
        return sockets.size;
      };
      window.fetch=async(...args)=>{
        const response=await nativeFetch(...args);
        if(!response.ok||new URL(String(args[0]),location.href).pathname!=='/api/runs/'+fixture)return response;
        await gate;
        const run=await response.json();
        run.status='running';
        run.progress=Math.round(100*count/run.nodes.length);
        run.nodes=run.nodes.map((node,i)=>({...node,status:i<count?'completed':i===count?'running':'pending'}));
        return new Response(JSON.stringify(run),{headers:{'Content-Type':'application/json'}});
      };
    })()`});
    await cdp('Page.navigate',{url:base+'/runs/'+fleetRun+'?view=monitor'});
    try {
      await until(()=>has('[data-workspace-loading][role=status] .workspace-loading-lop .agent-mood'),'loading surface did not display Lop',7000);
    } catch(error) {
      throw new Error(error.message+' · '+await evaluate('document.body?.innerText?.slice(0,300) || location.href')+' · '+JSON.stringify(errors));
    }
    await evaluate('releaseLopFixture()');
    await until(()=>has(rail+'[aria-valuenow="4"][aria-valuemax="20"]'),'initial progress count mismatch');
    assert(await has(rail+'[data-progress-active=true] .collaboration-progress-position .agent-mood'));
    await sleep(1050);
    assert(await has(rail+'[aria-valuenow="4"]'),'the progress counter advanced without a completion');
    const samples=await evaluate(`new Promise((resolve,reject)=>{
      const rail=${JSON.stringify(rail)}, measurements=[], start=performance.now();
      if(!advanceLop(10))return reject(new Error('live event source missing'));
      let first;
      function frame(now){
        const row=document.querySelector(rail);
        if(!row||now-start>5000)return reject(new Error('progress did not settle'));
        const fill=row.querySelector('.collaboration-progress-track > i');
        const value=Number(row.getAttribute('aria-valuenow'));
        const matrix=new DOMMatrixReadOnly(getComputedStyle(fill).transform);
        if(value===10){first??=now;measurements.push([Math.round(now-first),matrix.a,value]);}
        if(first!==undefined&&now-first>=330)return resolve({measurements,lag:Math.round(first-start)});
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    })`);
    assert(samples.measurements.some(([,scale])=>scale>.205&&scale<.495),'no visual interpolation between completed counts');
    assert(Math.abs(samples.measurements.at(-1)[1]-.5)<.003,'fill did not settle at the verified count');
    assert(samples.measurements.every(row=>row[2]===10),'interpolation altered the accessible count');
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    assert(await evaluate('advanceLop(12)>0'));
    await until(()=>has(rail+'[aria-valuenow="12"]'),'reduced-motion count did not update');
    const reduced=await evaluate(`(() => {
      const row=document.querySelector(${JSON.stringify(rail)});
      const fill=row.querySelector('.collaboration-progress-track > i');
      return { prefersReduced:matchMedia('(prefers-reduced-motion: reduce)').matches, durations:getComputedStyle(fill).transitionDuration, ratio:new DOMMatrixReadOnly(getComputedStyle(fill).transform).a };
    })()`);
    assert(reduced.prefersReduced && reduced.durations.split(',').every(seconds=>Number.parseFloat(seconds)<=.001), 'reduced motion kept a visible transition: '+reduced.durations);
    assert(Math.abs(reduced.ratio-.6)<.003,'reduced motion introduced a stale visual endpoint');
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    const dockSelector='[data-lop-dock] [data-lop-trigger]';
    const inspectDock = async () => {
      await until(()=>has(dockSelector+' [data-lop-outline]'),'fixed-size dock Lop missing');
      return evaluate(`(() => {
        const button=document.querySelector(${JSON.stringify(dockSelector)});
        const face=button.querySelector('svg.agent-mood');
        const body=face.querySelector('[data-lop-outline]');
        const state=face.getAttribute('data-mood');
        const expanded=button.getAttribute('aria-expanded');
        const arrival=face.getAttribute('data-arrival');
        const bounds=el=>{const b=el.getBoundingClientRect();return [b.width,b.height]};
        const before={button:bounds(button), face:bounds(face), body:bounds(body)};
        const poses=[];
        for (const mood of ['idle','running','waiting','interrupted','failed','completed']) {
          face.setAttribute('data-mood',mood);
          face.setAttribute('data-arrival',mood);
          button.setAttribute('aria-expanded','true');
          const style=getComputedStyle(face);
          poses.push({mood,transform:style.transform,rotate:style.rotate,scale:style.scale,animated:face.getAnimations().length,
            button:bounds(button),face:bounds(face),body:bounds(body)});
        }
        if(expanded!==null)button.setAttribute('aria-expanded',expanded);else button.removeAttribute('aria-expanded');
        if(arrival!==null)face.setAttribute('data-arrival',arrival);else face.removeAttribute('data-arrival');
        if(state!==null)face.setAttribute('data-mood',state);
        return {before,poses};
      })()`);
    };
    const initialDock=await inspectDock();
    await viewport(920,500);
    const compactDock=await inspectDock();
    const near=(a,b)=>a.every((x,i)=>Math.abs(x-b[i])<.3);
    for (const {before,poses} of [initialDock,compactDock]) {
      assert(near(before.button,initialDock.before.button));
      assert(near(before.face,initialDock.before.face));
      assert(poses.every(p=>p.transform==='none'&&p.scale==='none'&&p.rotate==='none'&&p.animated===0
        &&near(p.button,before.button)&&near(p.face,before.face)&&near(p.body,before.body)),JSON.stringify(poses));
    }
    console.log('DESKTOP_LOP_FIXED_BODY_OK same outline and dock size in six states, normal and short windows');
    await viewport(1280,840);
    assert(await click(dockSelector));
    const guideButton='[data-lop-panel] [data-lop-jump=guide]';
    await until(()=>has(guideButton),'Lop did not show the handbook action');
    assert(await click(guideButton));
    const handbook='dialog[data-dot-guide][open]';
    await until(()=>has(handbook+' [data-guide-topic=meeting]'),'meeting-to-PM handbook topic missing');
    assert(await click(handbook+' [data-guide-topic=meeting]'));
    await until(()=>has(handbook+' [role=tabpanel]:not([hidden]) [data-guide-jump=meeting]'),'meeting chapter missing its shortcut');
    assert(await click(handbook+' [data-guide-topic=preview]'));
    const previewLink=handbook+' [role=tabpanel]:not([hidden]) [data-guide-jump=preview]';
    await until(()=>has(previewLink),'preview chapter missing its shortcut');
    assert(await click(previewLink));
    await until(()=>evaluate('location.pathname==="/preview"'),'handbook opened the wrong preview route');
    console.log('DESKTOP_LOP_HANDBOOK_OK meeting-to-PM and real preview routes');
    assert(await noOverflow());
    assert.deepEqual(errors,[]);
    await cdp('Page.close');
    await until(()=>e.exitCode!==null,'isolated desktop did not exit normally');
    browserServer=undefined;
    console.log('DESKTOP_LOP_MOTION_OK true 4→10→12 counts, '+samples.measurements.length+' measured frames, '+samples.lag+' ms to update, reduced motion');
  } else if (process.argv.includes('quality-monitor')) {
    await viewport(1000, 850);
    const activeCall={id:'active-fleet',runId:fleetRun,runTitle:'桌面集群四行专项',nodeId:fleetFocus,agentId:'opencode',agentLabel:'OpenCode',role:'implement',
      title:'隔离集群任务 19',model:'workbench/trial',reasoning:{mode:'fixed',level:'high',label:'高'},startedAt:at,status:'running'};
    await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
      const fetchNative=window.fetch;
      const reply=data=>new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});
      window.fetch=async(...args)=>{
        const response=await fetchNative(...args);
        if(!response.ok)return response;
        const url=new URL(String(args[0]),location.href);
        if(url.pathname===${JSON.stringify('/api/runs/'+fleetRun)}) {
          const run=await response.json();
          const row=run.nodes.find(node=>node.id===${JSON.stringify(fleetFocus)});
          if(row){row.status='running';row.startedAt=${JSON.stringify(at)};}
          return reply(run);
        }
        if(url.pathname==='/api/agents/activity' && url.searchParams.get('runId')===${JSON.stringify(fleetRun)}){
          const data=await response.json();return reply({...data,intervals:[${JSON.stringify(activeCall)},...data.intervals]});
        }
        return response;
      };
    })()`});
    await cdp('Page.navigate', {url:base+'/runs/'+fleetRun+'?view=monitor'});
    const spotlight = '.monitor-task[data-flow-row="task:'+fleetFocus+'"][aria-current=step]';
    await until(()=>has(spotlight),'active task did not receive focus');
    await until(()=>evaluate(`(() => {
      const row=document.querySelector('[data-agent-fleet] [data-current-task="task:'+fleetFocus+'"]'),wheel=row?.closest('[data-agent-fleet]');
      if(!row||!wheel)return false;
      const a=row.getBoundingClientRect(),b=wheel.getBoundingClientRect(),board=wheel.closest('.monitor-topology');
      return a.top>=b.top-1&&a.bottom<=b.bottom+1&&!!board.querySelector('.monitor-center')&&!!board.querySelector('.monitor-glass-delivery');
    })()`),'active task did not scroll into view');
    await sleep(500);
    if (process.argv.includes('wheel-only')) {
      await viewport(1440,900);
      await sleep(700);
      await screenshot();
    }
    await evaluate("document.querySelector('[data-agent-fleet]').dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:100}))");
    await until(()=>has('.monitor-follow-task[aria-pressed=false]'),'manual scroll did not pause');
    assert(await click('.monitor-follow-task'));
    await until(()=>has(spotlight),'follow did not resume');
    assert(!await has('.route-modes'),'superseded density switch returned');
    assert(await click('.monitor-agent-fold-all'),'detailed task disclosures still available');
    if (process.argv.includes('wheel-only')) {
      await until(()=>has('[data-agent-fleet]'),'member details unavailable');
      console.log('DESKTOP_WHEEL_OK');
    } else {
    const focused = '[data-agent-fleet] [data-flow-row="task:'+fleetFocus+'"]';
    const isVisible = `(() => {
      const fleet=document.querySelector('[data-agent-fleet]');
      const row=document.querySelector(${JSON.stringify(focused)});
      const jobs=row?.closest('[data-agent-chain]');
      const card=row?.closest('.monitor-agent-card');
      if(!fleet||!jobs||!card||!row||!row.closest('details')?.open) return false;
      const inside=(element,viewport)=>{const a=element.getBoundingClientRect(),b=viewport.getBoundingClientRect();return a.top>=b.top-2&&a.bottom<=b.bottom+2};
      const pane=fleet.closest('.run-monitor-scroll');
      if(!pane) return false;
      const inWindow=el=>{const box=el.getBoundingClientRect();return box.top>=0 && box.bottom<=innerHeight+1};
      return inside(row,pane) && inside(card.querySelector('.monitor-agent-top'),pane) &&
        inWindow(row) && inWindow(card.querySelector('.monitor-agent-top')) &&
        fleet.querySelectorAll('.monitor-agent-card').length===12 && fleet.scrollHeight>fleet.clientHeight && fleet.scrollTop>0 &&
        jobs.children.length===9 && jobs.scrollTop>0 && jobs.scrollHeight>jobs.clientHeight &&
        Math.abs(jobs.clientHeight-4*jobs.firstElementChild.getBoundingClientRect().height)<=2 &&
        inside(row,jobs) && inside(row,fleet) && inside(card.querySelector('.monitor-agent-top'),fleet) &&
        row.getAttribute('aria-current')==='step' && /trial/i.test(card.innerText) && !!card.querySelector('.reasoning-strength') &&
        Array.from(fleet.querySelectorAll('.monitor-agent-card')).filter(el=>/trial/i.test(el.innerText)).length===2;
    })()`;
    try {
      await until(()=>evaluate(isVisible),'installed monitor did not reveal the current card and its ninth task');
    } catch (error) {
      const state=await evaluate(`(() => {
        const fleet=document.querySelector('[data-agent-fleet]'), row=document.querySelector(${JSON.stringify(focused)});
        const card=row?.closest('.monitor-agent-card'), jobs=row?.closest('[data-agent-chain]');
        const pane=fleet?.closest('.run-monitor-scroll'), summary=card?.querySelector('.monitor-agent-top');
        const geometry=el=>el&&({rect:[el.getBoundingClientRect().top,el.getBoundingClientRect().bottom], scroll:[el.scrollTop,el.scrollHeight,el.clientHeight]});
        return {window:[innerWidth,innerHeight],page:document.scrollingElement?.scrollTop, fleet:geometry(fleet),row:geometry(row),
          card:geometry(card),summary:geometry(summary),jobs:geometry(jobs),pane:geometry(pane),open:row?.closest('details')?.open,
          current:row?.getAttribute('aria-current'),cards:fleet?.querySelectorAll('.monitor-agent-card').length,
          modelCards:[...fleet?.querySelectorAll('.monitor-agent-card')??[]].filter(el=>/trial/i.test(el.innerText)).length,
          count:jobs?.children.length,model:summary?.innerText,reasoning:!!card?.querySelector('.reasoning-strength')};
      })()`);
      throw new Error(error.message+' · '+JSON.stringify(state));
    }
    const jobsDisclosure = `document.querySelector(${JSON.stringify(focused)}).closest('details')`;
    assert(await evaluate(`(()=>{${jobsDisclosure}.querySelector('summary').click();return true})()`));
    await until(()=>evaluate(`!${jobsDisclosure}.open && !!document.querySelector('[data-agent-fleet] [data-current-task="task:${fleetFocus}"]')`),'folded card lost its current task summary');
    assert(await evaluate(`document.querySelectorAll('[data-agent-fleet] .monitor-agent-card').length===12`),'folding hid agent card identities');
    assert(await click('.monitor-follow-task'));
    await until(()=>evaluate(isVisible),'locate-current did not reopen the focused task list');
    const wheelAt = async (selector,deltaY) => {
      const box = await evaluate(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
      const x=box.left+Math.min(45,box.width/2), y=box.top+box.height/2;
      assert(x>0 && y>0 && x<1000 && y<850, 'wheel target outside installed viewport: '+x+','+y);
      await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:0,deltaY});
    };
    const jobsExpr = `document.querySelector(${JSON.stringify(focused)}).closest('[data-agent-chain]')`;
    const waitForWheelTarget = () => evaluate(`new Promise((resolve,reject)=>{
      const read=()=>[...document.querySelectorAll('[data-agent-fleet], [data-agent-fleet] details[open] [data-agent-chain], .run-monitor-scroll')]
        .map(el=>Math.round(el.scrollTop*10)/10).join(',');
      let last=read(), stableSince=performance.now(), start=stableSince;
      const sample=()=>{
        const now=performance.now(), next=read();
        if(next!==last){last=next;stableSince=now}
        if(now-stableSince>=180 && now-start>=560) return resolve(true);
        if(now-start>2400) return reject(new Error('scrolling did not settle before wheel test'));
        setTimeout(sample,35);
      };
      setTimeout(sample,35);
    })`);
    await waitForWheelTarget();
    const outerBefore = await evaluate(`document.querySelector('[data-agent-fleet]').scrollTop`);
    const innerBefore = await evaluate(`${jobsExpr}.scrollTop`);
    await wheelAt(focused,-72);
    await until(()=>evaluate(`document.querySelector('.monitor-follow-task')?.getAttribute('aria-pressed')==='false' &&
      ${jobsExpr}.scrollTop < ${innerBefore} && Math.abs(document.querySelector('[data-agent-fleet]').scrollTop-${outerBefore})<2`),'inner wheel scrolled the rail instead of its own list');
    assert(await click('.monitor-follow-task'));
    await until(()=>evaluate(isVisible),'locate-current did not recover from inner scroll');
    await waitForWheelTarget();
    const headerSelector = '[data-agent-fleet] .monitor-agent-card:has([data-current-task="task:'+fleetFocus+'"]) .monitor-agent-top';
    await wheelAt(headerSelector,-200);
    await until(()=>evaluate(`document.querySelector('.monitor-follow-task')?.getAttribute('aria-pressed')==='false' &&
      document.querySelector('[data-agent-fleet]').scrollTop < ${outerBefore}-10`),'outer wheel was overridden');
    assert(await click('.monitor-follow-task'));
    await until(()=>evaluate(isVisible),'locate-current did not restore both scroll positions');
    assert(await click('[data-current-task="task:'+fleetFocus+'"]'));
    await until(()=>has('[aria-label="关闭节点详情"]'),'current task name does not open node details');
    assert(await click('[aria-label="关闭节点详情"]'));
    assert(await click('.monitor-agent-fold-all'));
    await until(()=>evaluate(`!document.querySelector('.monitor-agent-disclosure[open]') && document.querySelectorAll('[data-agent-fleet] .monitor-agent-card').length===12`),'fold-all did not leave all agent cards intact');
    await viewport(1440, 960);
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await cdp('Page.reload');
    await until(()=>evaluate(isVisible),'wide installed monitor did not reveal the active card with reduced motion');
    assert(await noOverflow(), 'monitor caused wide workspace to overflow horizontally');
    assert.deepEqual(errors,[]);
    await cdp('Page.close');
    await until(()=>e.exitCode!==null,'isolated desktop did not exit normally');
    browserServer=undefined;
    console.log('DESKTOP_QUALITY_MONITOR_OK visible card header, nested follow, manual browsing and folding, model identity');
    }
  } else if (process.argv.includes('decision-trace')) {
    const url='/api/runs/'+decisionRun+'/meeting-trace';
    const result=await fetch(base+url);
    assert.equal(result.status,200);
    const trace=await result.json();
    assert.equal(trace.mode,'formal');
    assert.equal(trace.meetings[0]?.current,'same',JSON.stringify(trace));
    assert.equal(trace.meetings[0]?.tasks[0]?.links[0]?.path,decisionPath);
    for(const width of [1400,920]) {
      await viewport(width,850);
      await cdp('Page.navigate',{url:base+'/meetings/'+decisionRoom+'?tab=delivery'});
      await until(()=>has('.meeting-rehearsal'), 'meeting did not display the frozen example');
      await until(()=>has('.meeting-rehearsal a[href*=meeting-decision-trace]'), 'meeting did not link its exact formal run');
      assert(await hasText(decisionExpected));
      assert(await noOverflow());
      assert(await click('.meeting-rehearsal a[href*=meeting-decision-trace]'));
      await until(()=>has('[data-meeting-decision-trace][open] [data-picked-decision-case]'), 'linked preview did not reveal the exact selected case');
      assert(await hasText(decisionCase));
      assert(await hasText(decisionExpected));
      assert(await hasText('暂无版本匹配的核对记录'));
      assert(!await hasText('成品实测通过'));
      assert(await has('[data-meeting-decision-trace] a[href*="node=check-booking"]'));
      assert(await noOverflow());
    }
    await cdp('Page.navigate',{url:base+'/runs/'+decisionRun+'?view=plan'});
    await until(()=>has('[data-meeting-decision-trace]'),'frozen workbench plan lost the same decision');
    assert(await click('[data-meeting-decision-trace] > summary'));
    await until(()=>hasText(decisionExpected),'plan displayed a different acceptance scenario');
    assert.deepEqual(errors,[]);
    await cdp('Page.close');
    await until(()=>e.exitCode!==null,'isolated desktop did not exit normally');
    browserServer=undefined;
    console.log('DESKTOP_DECISION_TRACE_OK same frozen scenario from meeting to preview, plan task link, both widths, no invented results');
  } else if (process.argv.includes('pm-only') || isPmTrial) {
    for (const width of [1360, 960]) {
      await viewport(width, 800);
      if(isPmTrial) {
        await cdp('Page.navigate', { url: base + '/meetings/' + decisionRoom + '?tab=delivery' });
        const handoff='a[href="/new?meeting='+decisionRoom+'"]';
        await until(()=>has(handoff),'meeting did not expose the trial handoff');
        assert(await hasText('用当前规格试运行'));
        assert(await click(handoff));
        await until(()=>has('[data-meeting-team]'),'trial lost the meeting role roster');
        assert(await hasText('应用实现') && await hasText('交付审查'));
        assert(!await hasText('meeting-unused-implement'));
      } else await cdp('Page.navigate', { url: base + '/new' });
      await until(() => has('[data-new-run-models]'), '新建运行缺少 PM 配置入口');
      assert.equal(await hasText('固定分配'), false, '新建运行仍显示固定分配');
      assert.equal(await hasText('模型分配方式'), false, '新建运行仍显示模式切换');
      assert(await click('[data-new-run-models] > summary'), 'PM 配置不能展开');
      assert(await click('[data-new-run-grants] > summary'), '模型授权入口不能展开');
      await until(() => has('[data-model-grant-editor]'), '没有加载角色授权编辑器');
      assert(await noOverflow(), 'PM 配置在 ' + width + ' 像素下溢出');
      assert(await hasText('PM 选模'));
      assert(await evaluate(`document.querySelectorAll('[data-grant-slot]').length === 0`), '页面在用户授权前自动添加了候选');
    }
    const fill = (selector, value) => evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return false;
      const proto = Object.getPrototypeOf(element);
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, ${JSON.stringify(value)});
      element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', {bubbles:true}));
      return true;
    })()`);
    const buttonNamed = (label, exact = true) => `Array.from(document.querySelectorAll('button')).find(button =>
      ${exact ? 'button.textContent.trim() ===' : 'button.textContent.trim().includes('} ${JSON.stringify(label)}${exact ? '' : ')' })`;
    const clickNamed = (label, exact) => evaluate(`(() => {const b=${buttonNamed(label, exact)}; if(!b || b.disabled)return false;b.click();return true;})()`);
    async function authorize(role, name, model) {
      const section = '[data-grant-role=' + role + ']';
      if (!await has(section + ' select')) assert(await click(section + ' button[aria-label="添加' + name + '模型"]'));
      await until(() => has(section + ' select'), name + '没有打开授权面板');
      assert(await fill(section + ' select[aria-label="' + name + ' CLI"]', 'qwen'));
      const modelButton = section + ' button[aria-labelledby][aria-expanded]';
      assert(await click(modelButton), name + '模型选择器未打开');
      const query = section + ' input[aria-label="搜索或填写模型 ID"]';
      await until(() => fill(query, model), name + '模型输入框未出现');
      await evaluate(`document.querySelector(${JSON.stringify(query)}).dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))`);
      await until(() => clickNamed('加入' + name + '库'), name + '不能提交明确的本地候选');
    }
    if (!isPmTrial) {
      assert(await clickNamed('直接使用规格'));
      assert(await fill('[data-new-run-goal] textarea', '复核 PM 授权流程。请创建纯文本说明，并核对结果。'));
    }
    const planLabel=isPmTrial?'开始试运行任务拆解':'开始拆解';
    assert(!await clickNamed(planLabel), '无权限时不应启动拆解');
    await authorize('implement','实现','fixture/local-implement');
    await until(() => has('[data-grant-slot=I1]'), '实现授权未落到 I1');
    assert(!await clickNamed(planLabel), '缺少审查授权时不应启动拆解');
    // The editor focuses the next role in an animation frame. Wait for that
    // real keyboard handoff before opening its model picker via DevTools.
    await until(() => evaluate('document.activeElement?.getAttribute("aria-label") === "审查 CLI"'), '审查角色未接到焦点');
    await authorize('review','审查','fixture/local-review');
    await until(() => has('[data-grant-slot=R1]'), '审查授权未落到 R1');
    if (process.env.WORKFLOW_PM_ONLY_SCREENSHOT) {
      await evaluate(`document.querySelector('[data-pm-selection]').scrollIntoView({block:'start'})`);
      const screenshot = await cdp('Page.captureScreenshot',{format:'png'});
      await writeFile(process.env.WORKFLOW_PM_ONLY_SCREENSHOT,Buffer.from(screenshot.data,'base64'));
    }
    await until(() => clickNamed(planLabel), '同时有实现和审查授权后仍不能拆解');
    const runId = await until(() => evaluate(`location.pathname.match(/^\\/runs\\/([^/]+)$/)?.[1]`), '未创建回放运行');
    const result = await (await fetch(base + '/api/runs/' + runId)).json();
    assert.deepEqual((result.run ?? result).modelGrants, {implement:[{agentId:'qwen',model:'fixture/local-implement'}],review:[{agentId:'qwen',model:'fixture/local-review'}]});
    const draft = await until(async () => {
      const response = await fetch(base+'/api/runs/'+runId+'/plan-review');
      return response.ok && response.json();
    }, '没有生成待核对的回放草案');
    const planned = draft.dag.nodes.filter(node => node.type==='implement' || node.type==='review');
    assert(planned.some(node=>node.type==='implement') && planned.some(node=>node.type==='review'));
    assert(planned.every(node=>node.agentId==='qwen' && node.modelSlot===(node.type==='implement'?'I1':'R1')));
    if (isPmTrial) {
      assert.equal(result.run?.sourceMeetingId ?? result.sourceMeetingId,decisionRoom);
      assert.deepEqual((result.run?.meetingTeam ?? result.meetingTeam).map(role=>role.name),['应用实现','交付审查']);
      assert(planned.every(node=>['M1','M2','general'].includes(node.meetingRoleId)));
      assert(planned.some(node=>/^M[12]$/.test(node.meetingRoleId)),'the demo draft did not map any real meeting role');
      // A task in an unconfirmed draft is not yet a runnable node. Exercise
      // the node guard against a separate, persisted PM run with actual nodes.
      for (const childRoute of [runId+'/roles/product/messages',fleetRun+'/nodes/'+fleetFocus+'/messages']) {
        const response=await fetch(base+'/api/runs/'+childRoute,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'不得绕过 PM'})});
        assert.equal(response.status,409,childRoute);
        assert.equal((await response.json()).error,'pm_dialogue_only');
      }
      console.log('DESKTOP_PM_MEETING_TRIAL_OK frozen source roles; independent authorized model slots; API blocks direct child writes');
    }
    assert.deepEqual(errors, []);
    console.log('DESKTOP_PM_ONLY_OK 1360/960px; single entry, explicit empty grants, no document overflow');
    await cdp('Page.close');
    await until(() => e.exitCode !== null, '桌面验收程序未正常退出');
    browserServer = undefined; // Electron closed its own server.
  } else {
  if (process.platform==='win32' && process.argv.includes('ui-inventory')) {
    await until(()=>evaluate('document.visibilityState==="visible"'),'desktop main window never became visible during startup');
    assert(Number.isInteger(e.pid) && e.pid>0,'isolated desktop PID unavailable');
    const reading=`@(Get-CimInstance -ClassName Win32_Process -Filter "Name='launch-glyph.exe' AND ParentProcessId=${e.pid}").Count`;
    await until(()=>Number(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',reading],
      {encoding:'utf8',windowsHide:true,timeout:7000}).trim())===0,'native startup window outlived the visible isolated workbench');
    console.log('UI_PAGE_OK native-startup-clears-on-visible-workbench');
  }

  if (process.argv.includes('after') && process.env.WORKFLOW_CANVAS_CAPTURE_ONLY !== '1' &&
      await has('.studio-shell[data-window-chrome="windows"]')) {
    const launcher = '[aria-label="全局待处理"]';
    const inbox = 'dialog.global-inbox[open]';
    await until(()=>has(launcher),'global inbox button not available');
    for (const width of [undefined, 900]) {
      if (width) await viewport(width, 650);
      await evaluate('document.querySelector('+JSON.stringify(launcher)+').focus()');
      assert(await click(launcher));
      await until(()=>has(inbox),'global inbox did not open');
      const geometry = await evaluate(`(() => {
        const panel = document.querySelector('dialog.global-inbox[open]');
        const titlebar = document.querySelector('.studio-titlebar').getBoundingClientRect();
        const overlay = navigator.windowControlsOverlay;
        const native = overlay?.visible ? overlay.getTitlebarAreaRect() : null;
        const topInset = Math.max(titlebar.bottom, native ? native.y + native.height : 0);
        return {
          nativeHeight: native?.height ?? 0, topInset, viewportHeight: innerHeight,
          panelTop: panel.getBoundingClientRect().top, panelBottom: panel.getBoundingClientRect().bottom,
          buttons: ['刷新待办', '关闭待处理'].map(label => {
            const button = panel.querySelector('[aria-label="' + label + '"]');
            const { left, top, width, height } = button.getBoundingClientRect();
            const x = left + width / 2, y = top + height / 2;
            return { top, x, y, hit: button.contains(document.elementFromPoint(x, y)) };
          }),
        };
      })()`);
      if (!width) assert(geometry.nativeHeight > 0,'Windows native overlay was not measured');
      assert(geometry.topInset > 0 && geometry.panelTop >= geometry.topInset - 1,'drawer overlaps Windows title bar');
      assert(Math.abs(geometry.panelBottom - geometry.viewportHeight) <= 1,'drawer no longer fits viewport below title bar');
      assert(geometry.buttons.every(button=>button.top >= geometry.topInset && button.hit),'inbox caption actions are obstructed');
      const {x,y} = geometry.buttons[1];
      await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
      await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
      await until(async()=>!(await has(inbox)),'inbox close button did not receive pointer input');
      await until(()=>evaluate('document.activeElement === document.querySelector('+JSON.stringify(launcher)+')'),'inbox did not restore focus');
    }
    await cdp('Emulation.clearDeviceMetricsOverride');
    console.log('UI_PAGE_OK global-inbox-titlebar');
  }

  if (process.argv.includes('after') && process.env.WORKFLOW_CANVAS_CAPTURE_ONLY !== '1') {
    await cdp('Page.navigate',{url:base+'/'});
    const launcher='[aria-label="全局待处理"]';
    await until(()=>has(launcher),'global inbox launcher missing');
    assert(await click(launcher));
    const row='dialog.global-inbox[open] [data-inbox-entry="acceptance"]';
    await until(()=>has(row),'actual failed verification was not shown in the global inbox');
    assert(await click(row));
    const link='dialog.global-inbox[open] [data-inbox-detail] a';
    const requested='/runs/'+acceptanceId+'?view=graph&node=core&section=delivery';
    await until(()=>evaluate('document.querySelector('+JSON.stringify(link)+')?.getAttribute("href")==='+JSON.stringify(requested)),
      'global inbox pointed to a generic node instead of its delivery evidence');
    assert(await click(link));
    const proof='[role="dialog"][aria-modal="true"] [aria-label="交付证据"] [data-artifact-verification="failed"]';
    await until(()=>has(proof),'delivery link did not open the specific failure evidence');
    assert(await hasText('结果字段与约定不符。'));
    assert(!(await has('dialog.global-inbox[open]')),'inbox was left over the evidence dialog');
    assert(await click('[aria-label="关闭节点详情"]'));
    await until(()=>evaluate('!new URL(location.href).searchParams.has("node") && !new URL(location.href).searchParams.has("section")'),
      'a closed evidence destination leaked to the next node');
    await cdp('Page.navigate',{url:base+'/runs/'+acceptanceId+'?view=graph&node=render'});
    await until(()=>has('[role="dialog"][aria-modal="true"] [aria-label="任务概览"]:not([hidden])'),'ordinary node no longer defaults to overview');
    console.log('UI_PAGE_OK global-inbox-delivery-destination');

    if(process.argv.includes('ui-inventory')) {
      const panel='[role="dialog"][aria-modal="true"]:has([aria-label="关闭节点详情"])';
      await until(()=>evaluate('Boolean(document.querySelector('+JSON.stringify(panel)+')?.contains(document.activeElement))'),
        'deep-linked node did not finish focus setup');
      // Deliver Escape to the portalled panel without moving the native test window to the foreground.
      assert(await evaluate('Boolean(document.querySelector('+JSON.stringify(panel)+')?.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:true,cancelable:true})))'));
      try {
        await until(()=>evaluate('document.activeElement?.id==="run-tab-graph" && !document.querySelector('+JSON.stringify(panel)+')'),
          'deep-linked node close lost keyboard focus',5000);
      } catch(err) {
        console.log('UI_FOCUS_DEBUG',await evaluate('({active:document.activeElement?.id||document.activeElement?.tagName,nodePresent:!!document.querySelector('+JSON.stringify(panel)+'),query:location.search})'));
        throw err;
      }
      console.log('UI_PAGE_OK deep-linked-node-retains-return-focus');
    }

    // The node dialog and desk share a run URL. A changed query alone must not leave an inert desk.
    await cdp('Page.navigate',{url:base+requested});
    await until(()=>has(proof),'failed node evidence did not reopen');
    assert(await click('[aria-label="交付证据"] a[href*="deliveryNode"]'));
    const deskFocused=()=>evaluate(`(() => {
      const desk=document.querySelector('[data-delivery-review][open]');
      return desk?.querySelector('select[name=deliveryNode]')?.value==='core' &&
        document.activeElement===desk.firstElementChild && !document.getElementById('root').inert &&
        !document.querySelector('[aria-label="关闭节点详情"]');
    })()`);
    await until(deskFocused,'delivery navigation left the evidence modal or its focus lock over the desk');
    assert(await click('[data-delivery-review] a[href*="&node=core"]'));
    await until(()=>has('[aria-label="关闭节点详情"]'),'desk could not reopen node details');
    assert(await click('[aria-label="关闭节点详情"]'));
    await until(deskFocused,'closing node details lost the selected delivery');
    console.log('UI_PAGE_OK node-evidence-to-delivery-focus');
    await cdp('Page.navigate',{url:base+'/runs/'+acceptanceId+'?view=plan&deliveryNode=removed-p1-test'});
    await until(()=>has('[data-delivery-review][open] [data-delivery-unavailable]'),'expired delivery link was not made explicit');
    assert(!(await has('[data-delivery-review] [data-delivery-diff]')),'expired link exposed another delivery diff');
    assert(await evaluate('document.querySelector("[data-delivery-review] select[name=deliveryNode]")?.value===""'),'expired link implicitly selected another task');
    await cdp('Page.navigate',{url:base+'/runs/'+acceptanceId+'?view=plan&deliveryNode=core'});
    await until(()=>has('[data-delivery-review][open] [data-delivery-diff]'),'valid delivery link did not load the requested evidence');
    assert(!(await has('[data-delivery-review] [data-delivery-unavailable]')),'valid delivery link was reported as expired');
    console.log('UI_PAGE_OK delivery-scope-invalid-before-valid');
    await cdp('Page.navigate',{url:base+'/runs'});
    await until(()=>hasText('项目记录未载入 · 1 条只读'),'unavailable project record missing from desktop list');
    const recheck=()=>evaluate("(()=>{const b=[...document.querySelectorAll('li button')].find(b=>b.textContent.trim()==='重新检查');if(!b||b.disabled)return false;b.click();return true;})()");
    assert(await recheck());
    await until(()=>hasText('仍未读到运行日志'),'recheck did not distinguish still unavailable');
    await assert.rejects(lstat(offlineWorkspace),{code:'ENOENT'});
    const restored=join(offlineWorkspace,'.workflow-orchestrator','runs',offlineId);
    await mkdir(restored,{recursive:true});
    const restoredFacts={id:offlineId,title:'离线索引验收',goal:'隔离夹具',summary:'不得自动续跑',specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:[],nodes:{},workspaceRoot:offlineWorkspace};
    await writeFile(join(restored,'events.jsonl'),JSON.stringify({type:'run.created',at,runId:offlineId,run:restoredFacts})+'\n');
    assert(await recheck());
    await until(()=>hasText('已读到日志，请重启工作台载入并核验'),'readable record did not offer controlled restart');
    const live=(await (await fetch(base+'/api/runs')).json());
    assert(!live.some(run=>run.id===offlineId),'recheck loaded a run into the live scheduler');
    console.log('UI_PAGE_OK offline-project-visibility-and-readonly-recheck');
  }

  if (process.argv.includes('after') && process.env.WORKFLOW_CANVAS_CAPTURE_ONLY !== '1') {
    await cdp('Page.navigate',{url:base+'/runs/'+nodeEvidenceId+'?view=graph&node=core'});
    const dialog='[role="dialog"][aria-modal="true"]:has([aria-label="关闭节点详情"])';
    const area=dialog+' [aria-label="节点详情分区"]';
    await until(()=>has(area),'node detail evidence navigation did not open');
    const section=(n)=>area+' button:nth-child('+n+')';
    assert(await has(dialog+' [aria-label="任务概览"]:not([hidden])'));
    assert(await click(section(2)));
    await until(()=>has(dialog+' [data-node-call-log] summary'),'node call log did not open');
    assert(await click(dialog+' [data-node-call-log] summary'));
    await until(()=>has('[data-node-call="bound-core-first"] button'),'bound call not projected for this node');
    assert(!(await has('[data-node-call="tracked-render"]')),'another node leaked into the call list');
    assert(!(await has('[data-node-call="tracked-core"] button')),'legacy unbound call exposed an exact output button');
    const first='[data-node-call="bound-core-first"]', second='[data-node-call="bound-core-second"]';
    const output=' [aria-label="本次调用公开输出"]';
    const scopedText=(selector,text)=>evaluate('document.querySelector('+JSON.stringify(selector)+')?.textContent.includes('+JSON.stringify(text)+')');
    assert(await click(first+' button'));
    await until(()=>scopedText(first+output,'仅第一次独立调用输出'),'first call output not found');
    assert(!(await scopedText(first+output,'仅第二次独立调用输出')),'same-time call evidence crossed calls');
    assert(await click(second+' button'));
    await until(()=>scopedText(second+output,'仅第二次独立调用输出'),'second call output not found');
    assert(!(await has(first+output)),'first call stayed open after choosing another call');
    assert(!(await scopedText(second+output,'不应出现在公开调用证据里')),'non-public output reached evidence');
    assert(await click(section(3)));
    await until(()=>has(dialog+' [data-artifact-verification="unverified"]'),'missing verification was not labeled');
    assert(await click(dialog+' [data-attempt-history] summary'));
    await until(async()=>await hasText('没有记录到执行轮次。') || await hasText('没有可核实的版本差异'),'missing diff was not distinguished from zero changes');
    assert(await click(section(1)));
    await until(()=>has(dialog+' [aria-label="任务概览"]:not([hidden])'),'node overview unavailable after switching sections');
    assert(!(await has(dialog+' textarea')),'worker node exposed a direct composer instead of PM feedback');
    assert(await click(dialog+' [data-discuss-with-pm]'),'node did not provide the PM feedback entry');
    await until(()=>has('[data-flow-dialogue] [data-pm-task="core"]'),'returning to overview lost the exact PM feedback node');
    await until(()=>has('[data-flow-dialogue] textarea'),'PM composer was unavailable');
    assert(await has('[data-flow-dialogue] [aria-label="发送给编排器"]'),'feedback opened a non-PM composer');
    await until(async()=>!(await has(area)),'node detail did not close before opening PM');
    assert(await click('[data-flow-dialogue] [aria-label="关闭编排器对话"]'));
    await until(async()=>!(await has('[data-flow-dialogue]')),'PM feedback dialog did not close');
    const publicRoute=base+'/api/runs/'+nodeEvidenceId+'/events';
    const publicResult=await fetch(publicRoute);
    assert.equal(publicResult.status,200);
    const publicRows=await publicResult.json();
    assert(publicRows.some(row=>row.message==='仅第一次独立调用输出'),'public history lost known model content');
    assert(publicRows.every(row=>row.kind!=='thinking' && row.kind!=='session'),'private event appeared in runtime history');
    console.log('UI_PAGE_OK public-event-projection-in-installed-runtime');
    console.log('UI_PAGE_OK node-evidence-inspector');
  }


  if (process.argv.includes('after') && process.env.WORKFLOW_CANVAS_CAPTURE_ONLY !== '1') {
    const saved = await fetch(base+'/api/runs/'+graphId+'/workflow-template',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({name:'并行与汇合 · 桌面预览'})});
    assert.equal(saved.status,201,'could not save completed fixture as a template');
    const template = await saved.json();
    const before = await (await fetch(base+'/api/runs')).text();
    await cdp('Page.navigate',{url:base+'/new?template='+encodeURIComponent(template.id)});
    await until(()=>has('[data-template-preview][aria-label="模板预览"]'),'template preview did not load');
    const layer=(id)=>evaluate('document.querySelector('+JSON.stringify('[data-template-node="'+id+'"]')+')?.parentElement?.parentElement?.firstElementChild?.textContent');
    assert.equal(await layer('core'),'第 1 层');
    assert.equal(await layer('render'),'第 1 层');
    assert.equal(await layer('assemble'),'第 2 层');
    assert.equal(await layer('review'),'第 3 层');
    assert.equal(await layer('approve'),'第 4 层');
    assert(await click('[data-template-node="review"] summary'));
    await until(()=>hasText('前置任务：组装入口与交互、实现浏览器验收'),'exact prerequisites were not shown');
    assert(await hasText('未记录验收条件'),'unknown acceptance was not shown');
    assert(await evaluate('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="创建模板草案"&&b.disabled)'),
      'template could submit without choosing its workspace');
    assert.equal(await (await fetch(base+'/api/runs')).text(),before,'read-only preview created an unexpected run');
    console.log('UI_PAGE_OK template-preview');
  }

  const response=await fetch(base+'/api/runs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'本地视觉验收 · 多 Agent 协作',goal:'实现本地桌面任务清单并添加验收检查',workspaceRoot:project})});
  if(response.status!==201)throw Error('mock workflow create failed: '+response.status+' '+(await response.text()).slice(0,450));
  const run=await response.json();
  const route=base+'/runs/'+run.id+'?view=monitor';
  await cdp('Page.navigate',{url:route});
  await until(()=>has('.monitor-timeline'),'monitor did not render');
  await until(()=>has('.monitor-span,.monitor-event'),'mock activity was not displayed');

const output = process.argv[3];
if (!output) throw Error('Specify screenshot output directory');
await mkdir(output,{recursive:true});

const post=async (path,body)=>{const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw Error(path+' '+r.status+' '+(await r.text()).slice(0,350));return r.json();};
const catalogue=await(await fetch(base+'/api/agents')).json();
const profileId=(Array.isArray(catalogue)?catalogue:catalogue.agents??[])[0]?.id;
assert(profileId,'mock agent catalogue empty');
const member=(name,responsibility)=>({agentId:profileId,name,responsibility,prompt:responsibility});
const room=await post('/api/meetings',{workspaceRoot:project,title:'验收规则评审',agenda:'明确订单校验的可重复执行标准，并核对交付证据。',mode:'manual',host:{agentId:profileId},roles:[member('产品经理','明确验收范围'),member('审查员','复核证据')]});
const cases=[['graph-layered','/runs/'+longId+'?view=graph','.react-flow__node'],['graph-dense','/runs/'+denseId+'?view=graph','.react-flow__node'],['graph-parallel','/runs/'+graphId+'?view=graph','.react-flow__node'],['meeting-room','/meetings/'+room.id,'.meeting-shell'],

 ['home','/','.entry-stat-grid'], ['new','/new','.studio-page'], ['meetings','/meetings','.studio-page h1'],
 ['proposals','/proposals','.studio-page h1'], ['records','/runs','.studio-page h1'],
 ['not-found','/ui-audit-missing-route','a[href="/runs"]'],
 ['agents','/agents','.studio-page h1'], ['settings','/settings','.studio-page h1'],
 ['graph','/runs/'+run.id+'?view=graph','.react-flow__node'], ['plan','/runs/'+run.id+'?view=plan','[id="run-panel-plan"]'],
 ['board','/runs/'+run.id+'?view=board','[id="run-panel-board"]'], ['events','/runs/'+run.id+'?view=events','[id="run-panel-events"]'],
 ['monitor','/runs/'+run.id+'?view=monitor','.monitor-topology'],
 ['monitor-insights','/runs/'+insightId+'?view=monitor','.monitor-insight-usage'],
 ['monitor-token-mix','/runs/'+mixId+'?view=monitor','.monitor-insight-usage']
];
if (process.argv.includes('after')) {
  await cdp('Page.navigate',{url:base+'/meetings/'+evidenceRoom});
  await until(()=>has('.meeting-decision-overview'),'meeting evidence fixture did not render');
  const more = '.meeting-decision-overview button.studio-button';
  assert(await evaluate('Array.from(document.querySelectorAll('+JSON.stringify(more)+')).some(x=>x.textContent.includes("查看全部 4 项"))'));
  assert(await evaluate('Array.from(document.querySelectorAll('+JSON.stringify(more)+')).find(x=>x.textContent.includes("查看全部 4 项")).click() || true'));
  await until(()=>evaluate('new URL(location.href).searchParams.get("tab")==="review"'),'more button did not open review');
  await cdp('Page.navigate',{url:base+'/meetings/'+evidenceRoom+'?tab=adjudication'});
  const disclosure = '.decision-question summary.studio-button';
  await until(()=>has(disclosure),'evidence disclosure not found');
  assert(await click(disclosure));
  assert(await evaluate('document.querySelector(".decision-question details").open'));
  assert(await hasText('用户补充：只验证离线读取。'));
  assert(await hasText('原始议题 · 背景'));
  const capture=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  await writeFile(join(output,'meeting-evidence.png'),Buffer.from(capture.data,'base64'));
}
if (process.argv.includes('after')) {
  await cdp('Page.navigate',{url:base+'/runs/'+reviewId+'?view=plan'});
   await until(()=>hasText('交叉核对未完成'),'unavailable review evidence was not labelled');
   assert(await hasText('等待公开进展超时。'));
   const draftScope='[aria-label="任务草案"]';
   assert(!(await evaluate('Array.from(document.querySelectorAll("[aria-label=任务草案] button")).some(el=>["重试核对","开始核对","编辑任务"].includes(el.textContent.trim()))')),'draft retained a direct review/edit command');
   const before=await (await fetch(base+'/api/runs/'+reviewId)).json();
   const review=await (await fetch(base+'/api/runs/'+reviewId+'/plan-review')).json();
   assert.equal(review.verification.status,'unavailable');
   await evaluate('(()=>{const original=window.fetch;window.__draftWrites=0;window.fetch=async(...args)=>{if(new URL(String(args[0]),location.href).pathname.startsWith('+JSON.stringify('/api/runs/'+reviewId)+')&&(args[1]?.method??"GET")!=="GET")window.__draftWrites++;return original(...args);};})()');
   assert(await click(draftScope+' [data-plan-task="implement"]'));
   await until(()=>evaluate('Array.from(document.querySelectorAll("[aria-label=任务草案] button")).some(el=>el.textContent.trim()==="向编排器汇报想法")'),'draft-specific PM feedback missing');
   await evaluate('Array.from(document.querySelectorAll("[aria-label=任务草案] button")).find(el=>el.textContent.trim()==="向编排器汇报想法").click()');
   await until(()=>has('[data-flow-dialogue] [data-pm-task="implement"]'),'draft feedback lost the exact task');
   assert(await has('[data-flow-dialogue] textarea'));
   assert(await hasText('草案任务 · 实现离线公告'));
   assert.equal(await evaluate('window.__draftWrites'),0,'reading a draft or opening PM fired a mutation');
   const state=await (await fetch(base+'/api/runs/'+reviewId)).json();
   assert(state.planDraft && state.planDraft.revision===reviewRevision && state.nodes.length===0,'opening PM feedback rewrote or dispatched the unconfirmed draft');
   assert.equal(state.planDraft.revision,before.planDraft.revision);
   assert(await click('[data-flow-dialogue] [aria-label="关闭编排器对话"]'));
   console.log('UI_PAGE_OK plan-review-readonly-and-pm-feedback');
  await cdp('Page.navigate',{url:base+'/runs/'+partialReviewId+'?view=plan'});
  await until(()=>hasText('部分核对 1/2'),'partial review scope was labelled as complete');
  assert(await hasText('人工核对后确认并派发'));
  await evaluate('Array.from(document.querySelectorAll("summary")).find(el=>el.textContent.includes("查看未纳入核对")).click()');
  assert(await hasText('这些任务因输入预算未送给核对 Agent'));
  const partialState = await (await fetch(base+'/api/runs/'+partialReviewId)).json();
  assert(partialState.planDraft && partialState.nodes.length===0,'partial review inspection unexpectedly dispatched work');
  console.log('UI_PAGE_OK plan-review-partial');

}
const captureOnly=process.env.WORKFLOW_CANVAS_CAPTURE_ONLY==="1";
const failures=[];
for(const [name,path,selector] of cases) {
 if(captureOnly && name!=="graph-layered") continue;
 try {
  await cdp('Page.navigate',{url:base+path});
  await until(async()=>await has(selector)&&await evaluate('document.readyState === "complete"'),name+' failed to render',8000);
  if(process.argv.includes('ui-inventory')) {
    await viewport(1440,960);
    await sleep(160);
    await recordAx(name);
  }
  for(const width of [1440,1100,900]) {
   await viewport(width,960);
   await sleep(width===1440?425:180);
   assert(await noOverflow(),name+' page overflow at '+width);
   assert(await evaluate('document.querySelector("main")?.scrollWidth <= document.querySelector("main")?.clientWidth + 2'),name+' workspace overflow at '+width);
   if (name==='home' && process.argv.includes('after')) {
     const states = await evaluate(`[...document.querySelectorAll('[data-workspace=home] [data-run-state]')].map(link => ({
       href:new URL(link.href).searchParams.get('status'), width:link.getBoundingClientRect().width,
       height:link.getBoundingClientRect().height
     }))`);
     assert.equal(states.length,6,'home must present one link for each of the six run states');
     assert.equal(new Set(states.map(x=>x.href)).size,6,'home status filters are duplicated');
     assert(states.every(x=>x.href && x.width>0 && x.height>=32),'a status filter is not usable at '+width);
     assert.equal(await evaluate(`document.querySelectorAll('nav[aria-label="主导航"] [aria-current=page]').length`),1);
     assert(await evaluate('document.querySelectorAll("[data-home-recent] [data-recent-run]").length<=5'),'recent list is not bounded');
   }
   if (name==='monitor' && process.argv.includes('after') && width===900) {
     assert(await evaluate('Array.from(document.querySelectorAll(".monitor-outlet-port")).every(x => getComputedStyle(x).display === "none")'));
     assert(await evaluate('Array.from(document.querySelectorAll(".monitor-outlet-jump")).some(x => getComputedStyle(x).display !== "none")'));
     await until(()=>evaluate('Array.from(document.querySelectorAll(".monitor-connection")).every(x=> !["files", "reports"].includes(x.dataset.link))'),'delivery paths did not clear after narrow layout');
   }
   if (name==='monitor-insights' && process.argv.includes('after')) {
     const [left,right] = await evaluate('Array.from(document.querySelectorAll(".monitor-insight-card")).map(el=>el.getBoundingClientRect().toJSON())');
     const contentWidth = await evaluate('document.querySelector(".monitor-insight-grid").getBoundingClientRect().width');
     assert(Math.abs(left.width-right.width)<1,'insight cards differ in width');
     // The cards reflow by content width, not by the outer viewport before the sidebar.
     if (width>960 && contentWidth>=860) {
       assert(Math.abs(left.y-right.y)<1 && Math.abs(left.height-right.height)<1 && right.x>=left.right,'insight panels are not aligned');
     } else {
       assert(right.y>=left.bottom && Math.abs(right.x-left.x)<1,'insight panels did not stack evenly');
     }
   }
   if(width===1440 || width===900 && ['home','graph','graph-layered','graph-dense','monitor','meetings','monitor-insights'].includes(name)){
    const pic=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await writeFile(join(output,name+'-'+width+'.png'),Buffer.from(pic.data,'base64'));
   }
  }

  if(captureOnly) { console.log("UI_PAGE_OK",name); continue; }
  if (name==='home' && process.argv.includes('after')) {
    const stateLink='[data-workspace=home] a[data-run-state][href*="status=failed"]';
    assert(await click(stateLink),'failure filter is not actionable');
    await until(()=>evaluate('location.pathname==="/runs" && new URL(location.href).searchParams.get("status")==="failed"'),'home status filter did not open matching records');
  }

  if (name==='graph' && process.argv.includes('after')) {
    await viewport(1100,720);
    await until(()=>has('[aria-label="全屏编排图"]'),'canvas full screen trigger missing');
    assert(await click('[aria-label="全屏编排图"]'));
    const expanded='.workflow-canvas[data-fullscreen="true"]';
    await until(()=>has(expanded),'canvas did not enter full screen');
    const bounds=await evaluate(`(() => {
      const canvas=document.querySelector(${JSON.stringify(expanded)}).getBoundingClientRect();
      const title=document.querySelector('.studio-titlebar')?.getBoundingClientRect();
      const overlay=navigator.windowControlsOverlay;
      const native=overlay?.visible?overlay.getTitlebarAreaRect():null;
      return {top:canvas.top, inset:Math.max(title?.bottom ?? 0,native ? native.y+native.height : 0),bottom:canvas.bottom};
    })()`);
    assert(bounds.top>=bounds.inset-1 && bounds.bottom<=720+1,'fullscreen graph overlaps the native title bar or viewport');
    assert(await click('[aria-label="退出全屏编排图"]'));
    await until(()=>has('.workflow-canvas[data-fullscreen="false"]'),'canvas did not exit full screen');
    console.log('UI_PAGE_OK canvas-fullscreen-titlebar');
    const trigger='button.run-view-dialogue';
    assert(await evaluate(`(()=>{const button=document.querySelector(${JSON.stringify(trigger)});if(!button)return false;button.focus();button.click();return true;})()`));
    await until(()=>has('[data-flow-dialogue][aria-modal=true]'),'role dialog did not open');
    await until(()=>evaluate(`Boolean(document.activeElement?.closest('[data-flow-dialogue]'))`),'role dialog did not receive keyboard focus');
    assert(await evaluate(`document.querySelector('#root')?.inert === true`),'background remained interactive underneath the dialog');
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',isComposing:true,bubbles:true,cancelable:true}))`);
    assert(await has('[data-flow-dialogue]'),'IME Escape unexpectedly discarded the open dialog');
    const quickKey=`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',ctrlKey:true,bubbles:true,cancelable:true}))`;
    await evaluate(quickKey);
    assert(!(await has('dialog.studio-quick-dialog[open]')),'workspace search opened above role dialog');
    await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until(async()=>!(await has('[data-flow-dialogue]')),'unmodified Escape did not close role dialog');
    await until(()=>evaluate(`document.activeElement?.matches(${JSON.stringify(trigger)})`),'Escape did not restore focus to role-dialog trigger');
    await evaluate(quickKey);
    await until(()=>has('dialog.studio-quick-dialog[open]'),'quick jump remained disabled after closing role dialog');
    assert(await click('[aria-label="关闭快速跳转"]'));
    await until(async()=>!(await has('dialog.studio-quick-dialog[open]')),'quick jump did not close');
    console.log('UI_PAGE_OK role-dialog-keyboard');
  }

  if (name==='events' && process.argv.includes('after')) {
    await until(()=>has('[data-event-connection="live"]'),'event connection did not reach its real SSE checkpoint');
    console.log('UI_PAGE_OK event-stream-connected-after-checkpoint');
    const findAction=(label)=>evaluate(`(() => {
      const button=[...document.querySelectorAll('#run-panel-events button')].find(b=>b.textContent.trim()===${JSON.stringify(label)});
      if (!button || button.disabled) return false;
      button.click(); return true;
    })()`);
    await until(()=>findAction('暂停跟随'),'event pause is unavailable');
    await until(()=>hasText('已暂停跟随'),'event list did not pause');
    assert(await findAction('回到最新'));
    await until(async()=>!(await hasText('已暂停跟随')),'event list did not resume');
    console.log('UI_PAGE_OK event-stream-pause-and-resume');
  }
  if (name==='proposals' && process.argv.includes('after')) {
    await until(async()=>await has('[data-proposal-empty]') || await has('.proposal-filters'),'proposal content not ready');
    assert(await evaluate(`(() => {
      const controls=document.querySelectorAll('[role="group"][aria-label="方案状态"]');
      return controls.length===1 ? controls[0].querySelectorAll('[aria-pressed=true]').length===1 :
        controls.length===0 && Boolean(document.querySelector('[data-proposal-empty] a[href="/meetings"]'));
    })()`),'proposal filters duplicated or empty next step missing');
    if (await has('.proposal-filters')) {
      assert(await evaluate("(() => {const b=Array.from(document.querySelectorAll('.proposal-filters button')).find(b=>b.textContent.includes('有交付'));if(!b)return false;b.click();return true})()"));
      await until(()=>hasText('没有符合条件的方案'),'proposal status filter did not show an empty result');
      assert(await evaluate("(() => {const b=Array.from(document.querySelectorAll('[data-proposal-empty] button')).find(b=>b.textContent.trim()==='清除筛选');if(!b)return false;b.click();return true})()"));
      await until(async()=>!(await has('[data-proposal-empty]')),'proposal filters did not reset');
    }
  }
  if (name==='not-found' && process.argv.includes('after')) {
    await until(()=>hasText('找不到这个页面'),'missing page rendered the wrong title');
    const next='main a[href="/runs"]';
    assert(await click(next),'missing page lacks direct recovery');
    await until(()=>evaluate('location.pathname==="/runs"'),'missing page recovery did not open the run list');
  }
  if (name==='records' && process.argv.includes('after')) {
    await until(()=>hasText('桌面视觉验收 · 并行任务与汇流'),'archived fixture missing from run history');
    assert(!(await hasText('## 视觉测试专用摘要')),'raw Markdown leaked into the run list');
    const deleteSelector = '.run-record-delete[aria-label="删除运行 桌面视觉验收 · 并行任务与汇流"]';
    const box = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(deleteSelector)});
      el.scrollIntoView({block:'center'});
      const {x,y,width,height} = el.getBoundingClientRect();
      return {x:x+width/2,y:y+height/2};
    })()`);
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...box,buttons:0,pointerType:'mouse'});
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...box,button:'left',buttons:1,clickCount:1,pointerType:'mouse'});
    try {
      await sleep(140);
      const pressed = await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(deleteSelector)});
        const {y,height} = el.getBoundingClientRect();
        const hit=document.elementFromPoint(${box.x},${box.y});
        return {center:y+height/2,active:el.matches(':active'),hit:hit?.closest('button')?.className ?? hit?.outerHTML.slice(0,170),visible:el.contains(hit)};
      })()`);
      assert(pressed.active && pressed.visible && Math.abs(pressed.center-box.y)<.5,'delete button jumped or was clipped on press: '+JSON.stringify({box,pressed}));
    } finally {
      await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...box,button:'left',buttons:0,clickCount:1,pointerType:'mouse'});
    }
    await until(()=>evaluate('document.querySelector("dialog[open]")?.textContent.includes("无可同步清理的 Agent 会话")'),
      'delete preview did not explain why no sessions can be removed');
    assert(!(await has('dialog[open] input[type=checkbox]')));
    await evaluate('Array.from(document.querySelectorAll("dialog[open] button")).find(x=>x.textContent==="取消").click()');
    await until(async()=>!(await has('dialog[open]')),'cancel did not close the delete dialog');
    assert(await hasText('桌面视觉验收 · 并行任务与汇流'));
  }

  if (name==='monitor' && process.argv.includes('after')) {
    assert(await evaluate('document.querySelector(".monitor-objective h4").textContent.trim() === "本地视觉验收 · 多 Agent 协作"'));
    assert.equal(await evaluate('document.querySelector(".monitor-objective").childElementCount'),1);
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".run-view-tabs [role=tab]")).map(x=>x.id)'), ['run-tab-plan','run-tab-graph','run-tab-board','run-tab-monitor','run-tab-events']);
    assert.equal(await evaluate('document.querySelector(".run-view-actions").childElementCount'),2);
    assert(await has('.monitor-insight-execution'));
    assert(await has('.monitor-task-rail'));
    assert(await evaluate('[...document.querySelectorAll(".monitor-task-rail-item")].every(row => row.querySelectorAll(".monitor-task-rail-dot").length===1 && !row.querySelector(".monitor-port-target"))'));
    assert(await has('.monitor-insight-usage'));
    assert(await hasText('上下文洞察'));
    assert(await evaluate('document.querySelector(".monitor-insight-usage").textContent.includes("未上报 Token") || document.querySelector(".monitor-insight-usage").textContent.includes("没有用量采集记录")'));
    for(const feature of ['prefers-reduced-transparency','prefers-reduced-motion']){
      await cdp('Emulation.setEmulatedMedia',{features:[{name:feature,value:'reduce'}]});
      assert(await evaluate('matchMedia('+JSON.stringify('('+feature+': reduce)')+').matches'));
      if(feature==='prefers-reduced-transparency')assert.equal(await evaluate('getComputedStyle(document.querySelector(".run-view-bar")).backdropFilter'),'none');
    }
    await cdp('Emulation.setEmulatedMedia',{features:[]});
    assert(await click('.monitor-coordinator-open'));
    await until(()=>has('[aria-label="调用与进展"]'),'unified call observation did not appear');
    assert(await hasText('最近可见进展'));
    assert(await hasText('调用返回不代表产物通过验收'));
  }

  if (name==='monitor-token-mix' && process.argv.includes('after')) {
    await until(()=>has('.monitor-insight-mix[role="img"] > span'),'complete input/output usage did not render a chart');
    assert.equal(await evaluate('document.querySelector(".monitor-insight-mix > span").style.width'),'75%','chart counted cache twice or used the wrong denominator');
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    try {
      assert(await evaluate(`getComputedStyle(document.querySelector(".monitor-insight-mix > span")).transitionDuration
        .split(',').every(value => parseFloat(value) * (value.trim().endsWith('ms') ? 1 : 1000) <= 1)`),
      'reduce motion left a perceptible chart animation');
    } finally { await cdp('Emulation.setEmulatedMedia',{features:[]}); }
  }
  if (name==='monitor-insights' && process.argv.includes('after')) {
    assert(!(await has('.monitor-insight-mix')),'partial Token reports produced a misleading ratio');
    await until(()=>has('.monitor-task-rail-item[data-task-state="interrupted"] .monitor-task'),'recovered task was not shown as interrupted on the rail');
    await until(()=>evaluate('document.querySelector(".monitor-insight-usage")?.textContent.includes("Token · 已上报小计")'),'reported token total missing');
    assert(await evaluate('document.querySelector(".monitor-insight-usage").textContent.includes("1 / 2 次")'));
    assert(await hasText('已观测工具调用'));
    assert(await hasText('缓存读取'));
    assert(!(await hasText('执行时长中位数')));
    const railSelector = '.monitor-task-rail-item[data-task-state="interrupted"] .monitor-task';
    const before = await evaluate(`JSON.stringify(document.querySelector(${JSON.stringify(railSelector)}).getBoundingClientRect())`);
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(railSelector)}),'::before').animationName`),'none');
    assert.equal(await evaluate(`JSON.stringify(document.querySelector(${JSON.stringify(railSelector)}).getBoundingClientRect())`),before);
    await cdp('Emulation.setEmulatedMedia',{features:[]});
  }
  if (['graph','graph-parallel','graph-dense','graph-layered'].includes(name)) {
    assert(await has('.workflow-canvas[data-links=structure]'));
    if (name === 'graph-layered') {
      assert(await evaluate("(()=>{const cards=[...document.querySelectorAll('.react-flow__node')]; const get=id=>cards.find(el=>el.dataset.id===id).getBoundingClientRect(); const rects=['step5','step6','step8'].map(get).sort((a,b)=>a.left-b.left); return rects[0].top===rects[1].top && rects[1].top===rects[2].top && rects[0].right<=rects[1].left && rects[1].right<=rects[2].left;})()"),'parallel tasks are not three separate same-rank cards');
      assert(await evaluate('document.querySelector(".run-header-metadata")?.textContent.includes("需求版本 v1")'),'requirements revision is not identifiable');
      const curveFork = async (focused=false) => evaluate(`(() => {
        const q=id=>document.querySelector('.react-flow__node[data-id="'+id+'"]');
        const anchor=(id,side)=>q(id).querySelector('.react-flow__handle-'+side).getBoundingClientRect();
        const source=anchor('step4','bottom'), targets=['step5','step6','step8'].map(id=>anchor(id,'top')), seen=new Set();
        for (const p of document.querySelectorAll('.workflow-dependency${focused?'[data-related=true]':''}[data-state=failed] .workflow-dependency-base')){
          const d=p.getAttribute('d'),m=p.getScreenCTM();
          if(!m||!p.getAttribute('marker-end')||!d || /[HVQL]/i.test(d)||!d.includes('C'))continue;
          const a=p.getPointAtLength(0).matrixTransform(m), b=p.getPointAtLength(p.getTotalLength()).matrixTransform(m);
          if(Math.abs(a.x-(source.left+source.right)/2)>1 || Math.abs(a.y-source.bottom)>1)continue;
          targets.forEach((r,i)=>{if(Math.abs(b.x-(r.left+r.right)/2)<1 && Math.abs(b.y-r.top)<1)seen.add(i);});
        }
        return seen.size===3;
      })()`);
      assert(await curveFork(),'initial failed fork must reach all three distinct live ports with smooth curves');
      const step4='.react-flow__node[data-id="step4"] .workflow-step-toggle';
      assert(await click(step4),'cannot select the source of the parallel split');
      await until(()=>curveFork(true),'selected fork changed path family or lost a receiving port');
      const selectedGraph=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      await writeFile(join(output,'graph-selected-fork.png'),Buffer.from(selectedGraph.data,'base64'));
      if (await has('[aria-label="清除节点选择"]')) assert(await click('[aria-label="清除节点选择"]'));
      console.log('UI_PAGE_OK canvas-selected-fork-smooth-dependencies');
      await click('[aria-label="返回流程顺序"]');
      await until(()=>has('.workflow-canvas[data-links=sequence] [data-sequence-task]'),'optional task order did not open');
      assert.equal(await evaluate('document.querySelectorAll("[data-sequence-task]").length'),15);
      const failedLocator='[data-sequence-locate=failed]';
      for(const id of ['step5','step6','step8','step5']){
        assert(await click(failedLocator));
        await until(()=>evaluate(`(() => {
          const card=document.querySelector('.workflow-sequence-card[data-selected=true] [data-sequence-task]');
          if(card?.dataset.sequenceTask!==${JSON.stringify(id)})return false;
          const top=card.getBoundingClientRect().top-document.querySelector('.workflow-graph-stage').getBoundingClientRect().top;
          return top>=0 && top<30;
        })()`),'sequence did not cycle to '+id);
      }
      console.log('UI_PAGE_OK canvas-sequence-parallel-locators');
      await click('[aria-label="返回流程图"]');
      await until(()=>has('.workflow-canvas[data-links=structure] .react-flow__node'),'return to flow diagram failed');
    }
    const count = await evaluate('document.querySelectorAll(".react-flow__node").length');
    assert(count > 0);
    assert(!(await has('.workflow-rank-board')));
    if (name === 'graph-dense') {
      assert.equal(count,14);
      assert(await evaluate("document.querySelectorAll('.workflow-dependency-base').length===24 && [...document.querySelectorAll('.workflow-dependency-base')].every(p=>p.getAttribute('d').includes('C')&&!/[HVLQ]/i.test(p.getAttribute('d')))") ,'each fork/join dependency should own one smooth curve');
      assert(await evaluate('parseInt(document.querySelector(".workflow-scale").textContent,10)>=65'));
      await click('[aria-label="适应画布"]');
      await until(()=>evaluate('parseInt(document.querySelector(".workflow-scale").textContent,10)<55'),'full overview did not fit');
      await until(()=>evaluate('document.querySelectorAll(".react-flow__edge").length === 24'),'dense graph did not show its structural dependencies');
      await click('[aria-label="显示全部依赖"]');
      await until(()=>evaluate('document.querySelectorAll(".react-flow__edge").length === 25'),'full mode did not show every real dependency');
      assert(await has('.workflow-dependency[data-route=bypass]'));
      assert(await evaluate(`[...document.querySelectorAll('.workflow-dependency-base')].every(p => {
        const shortcut=p.closest('.workflow-dependency').dataset.shortcut==='true';
        return (getComputedStyle(p).strokeDasharray!=='none')===shortcut;
      })`),'physical detours or running state changed the semantic line pattern');
      assert(await evaluate("document.querySelectorAll('.workflow-dependency[data-shortcut=true]').length===1"),'the declared start→finish shortcut should remain visibly supplementary');
      assert(await evaluate('(() => { const nodes=[...document.querySelectorAll(".react-flow__node")]; const y=id=>nodes.find(el=>el.dataset.id===id).getBoundingClientRect().top; return y("start")<y("branch0") && y("branch0")===y("branch11") && y("branch11")<y("finish"); })()'));
    }
    if (name === 'graph-layered') {
      assert.equal(count,15);
      await until(()=>evaluate('document.querySelectorAll(".react-flow__edge").length === 17'),'15-node replay did not display the structural dependencies');
      assert(await evaluate('(() => {const paths=[...document.querySelectorAll(".workflow-dependency[data-state=failed] .workflow-dependency-base")]; return paths.length>0 && paths.every(p=>getComputedStyle(p).stroke==="rgb(106, 126, 155)");})()'),'failed branches overwhelm the default workflow lines');
      assert(await evaluate(`(() => {
        const cards=[...document.querySelectorAll(".workflow-node")].map(card=>card.getBoundingClientRect());
        const paths=[...document.querySelectorAll(".workflow-dependency[data-route=bypass] .workflow-dependency-base")];
        const point=new DOMPoint();
        return paths.length > 0 && paths.every(path=>{
          const matrix=path.getScreenCTM(), length=path.getTotalLength();
          if(!matrix || !Number.isFinite(length)) return false;
          for(let t=4;t<length-4;t+=4){
            const p=path.getPointAtLength(t);
            point.x=p.x;point.y=p.y;
            const {x,y}=point.matrixTransform(matrix);
            if(cards.some(card=>x>card.left+4 && x<card.right-4 && y>card.top+4 && y<card.bottom-4)) return false;
          }
          return true;
        });
      })()`),'a necessary bypass crossed a visible card');
      await click('.react-flow__node[data-id="step13"] .workflow-step-toggle');
      await until(()=>has('.workflow-neighbours'),'selected audit did not expose its true direct dependencies');
      assert.equal(await evaluate('document.querySelectorAll(".workflow-neighbours [aria-label=直接前置] button").length'),12);
      assert.equal(await evaluate('document.querySelectorAll(".workflow-neighbours [aria-label=直接下游] button").length'),1);
      await until(()=>evaluate('document.querySelectorAll(".workflow-dependency[data-related=true]").length === 13'),'audit did not display its twelve predecessors and one successor');
      await click('[aria-label="显示全部依赖"]');
      await until(()=>evaluate('document.querySelectorAll(".react-flow__edge").length === 30'),'complete mode missed real dependencies');
    }
    if (name === 'graph-parallel') {
      assert.equal(count,6);
      assert(await has('.workflow-dependency-base[d*="C"]'));
      await click('.react-flow__node[data-id="assemble"] .workflow-step-toggle');
      assert(await has('.workflow-selected-overlay'));
      await until(()=>evaluate('document.querySelectorAll(".workflow-dependency[data-related=true]").length === 3'),'selected node connections did not update after layout');
      assert(await has('.workflow-dependency[data-dim=true]'));
      if(process.argv.includes('ui-inventory')) {
        const clearHandles=await evaluate('[...document.querySelectorAll(".workflow-node")].every(card=>getComputedStyle(card).overflow==="visible"&&card.querySelector(".react-flow__handle"))');
        assert(clearHandles,'outer task card still clips graph handles');
        await viewport(560,840);
        await until(()=>evaluate('innerWidth===560'),'graph compact viewport unavailable');
        assert(await evaluate('(()=>{const check=document.querySelector("aside[aria-label=已选节点与直接依赖]"),canvas=document.querySelector(".workflow-graph-stage");if(!check||!canvas)return false;const a=check.getBoundingClientRect(),b=canvas.getBoundingClientRect();return a.width>0&&a.height>0&&a.top>=b.bottom-2&&a.right<=innerWidth+2;})()'),
          'selected task inspection disappeared or overlays the compact canvas');
        await viewport(900,960);
        console.log('UI_PAGE_OK graph-visible-handles-and-narrow-selection');
      }
    }
    await click('[aria-label="缩小编排图"]');
    assert(await has('.react-flow__node'));
    assert(await evaluate(`[...document.querySelectorAll('.workflow-dependency-base')].every(p => {
      const shortcut=p.closest('.workflow-dependency').dataset.shortcut==='true';
      return (getComputedStyle(p).strokeDasharray!=='none')===shortcut;
    })`),'selection or zoom changed the semantic line pattern');
  }
  if(name==='new'){
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"k",ctrlKey:true,bubbles:true,cancelable:true}))');
    await until(()=>has('dialog.studio-quick-dialog[open]'),'quick jump did not open',5000);
    await click('[aria-label="关闭快速跳转"]');
    assert.equal(await has('dialog.studio-quick-dialog[open]'),false);
  }

  if (name==='meeting-room') {
    await until(()=>has('.meeting-seat-select [data-member-role][aria-hidden="true"] .meeting-role-icon'),'meeting Agent card lacks its static semantic role mark');
    assert(await evaluate(`[...document.querySelectorAll('.meeting-seat-select')].every(button => {
      const role=button.querySelector('[data-member-role][aria-hidden="true"] .meeting-role-icon');
      const status=button.querySelector('[data-member-state]');
      return Boolean(role && status && status.textContent.trim().length && status.querySelector('svg[aria-hidden="true"]') &&
        button.querySelector('strong')?.textContent.trim().length && !button.querySelector('.agent-mood, [data-lop-outline], .meeting-lop-avatar'));
    })`),'meeting cards must have semantic role and separate labelled state, never a character face');
    console.log('UI_PAGE_OK meeting-agent-card-text-and-icon');
    const review=await evaluate('Array.from(document.querySelectorAll("[role=tab]")).find(el=>el.textContent.includes("方案与复核"))?.id');
    assert(review); await evaluate('document.getElementById('+JSON.stringify(review)+').click()');
    await until(()=>evaluate('document.getElementById('+JSON.stringify(review)+').getAttribute("aria-selected")==="true"'),'meeting tab not selected');
  }
  console.log('UI_PAGE_OK',name);
 } catch(err) { failures.push(err.message); }
}
if (process.argv.includes('after') && !captureOnly) {
  const button = (label, within = 'body') => evaluate(
    '(()=>{const b=Array.from(document.querySelectorAll('+JSON.stringify(within+' button')+')).find(el=>el.textContent.trim()==='+JSON.stringify(label)+'&&!el.disabled);if(!b)return false;b.click();return true;})()'
  );
  const hasButton=(label,within='body')=>evaluate('Array.from(document.querySelectorAll('+JSON.stringify(within+' button')+')).some(el=>el.textContent.trim()==='+JSON.stringify(label)+'&&!el.disabled)');
  try {
    await cdp('Page.navigate',{url:base+'/meetings/'+room.id});
    await until(()=>hasButton('转为任务草案'),'meeting draft action missing');
    await button('转为任务草案');
    await until(()=>hasButton('生成回放草案','dialog[open]'),'meeting preview failed to offer replay draft');
    assert(await hasText('确认生成任务草案'));
    assert(await hasText('确认前不会向'));
    await button('生成回放草案','dialog[open]');
    await until(()=>has('[aria-label="任务草案"]'),'meeting did not reach pending plan draft');
    const resultingRun = await evaluate('location.pathname.split("/").at(-1)');
    const facts=await(await fetch(base+'/api/runs/'+resultingRun)).json();
    assert(facts.planDraft && facts.nodes.length===0,'meeting handoff dispatched unattended work');
    console.log('UI_PAGE_OK meeting-guarded-draft');
  } catch(error) {failures.push('meeting handoff: '+error.message); console.log('GUARD_DEBUG', await evaluate('JSON.stringify([location.pathname,location.search,document.body.innerText.slice(-1400)])'));}

  try {
    const newRoom=title=>post('/api/meetings',{workspaceRoot:project,title,agenda:'用隔离会议检查发言、协作监控与重连。',
      mode:'manual',host:{agentId:profileId},roles:[member('产品经理','明确验收范围'),member('审查员','复核证据')]});
    const meeting=await newRoom('会议导航与实时发言实机验收');
    const other=await newRoom('隔离对照会议');
    const route='/api/meetings/'+meeting.id;
    const composer='[data-meeting-composer] textarea';
    const send='[data-meeting-send="note"]';
    const feed='.meeting-chat-feed[role="log"]';
    const attr=(selector,name)=>evaluate('document.querySelector('+JSON.stringify(selector)+')?.getAttribute('+JSON.stringify(name)+')');
    const visibleTab=(name)=>evaluate('(()=>{const tab=[...document.querySelectorAll(".meeting-shell [role=tab]")].find(x=>x.textContent.includes('+JSON.stringify(name)+'));if(!tab)return false;tab.click();return true})()');
    const draft=(value)=>evaluate('(()=>{const input=document.querySelector('+JSON.stringify(composer)+');if(!input)return false;Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,'+JSON.stringify(value)+');input.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
    const inFeed=(text)=>evaluate('Boolean(document.querySelector('+JSON.stringify(feed)+')?.textContent.includes('+JSON.stringify(text)+'))');
    await viewport(920, 800);
    await cdp('Page.navigate',{url:base+'/meetings/'+meeting.id});
    const expected=['分配角色','会议讨论','协作监控','方案与复核','人工裁决','交付与运行'];
    for (const label of expected) {
      await until(()=>evaluate('[...document.querySelectorAll(".meeting-shell [role=tab]")].some(x=>x.textContent.includes('+JSON.stringify(label)+'))'),'missing step '+label);
    }
    const titles=await evaluate('[...document.querySelectorAll(".meeting-shell [role=tab]")].map(e=>e.textContent.trim())');
    assert.deepEqual(titles.flatMap(t=>expected.filter(e=>t.includes(e))),expected,'meeting navigation did not follow the actual workflow');
    assert(await visibleTab('分配角色'));
    await until(()=>evaluate('[...document.querySelectorAll(".meeting-shell [role=tab]")].some(e=>e.ariaSelected==="true"&&e.textContent.includes("分配角色"))'),'roles were not the selected task');
    assert(await visibleTab('会议讨论'));
    await until(()=>has(composer),'discussion composer not reachable');
    await until(()=>has('[data-meeting-connection="live"]'),'installed meeting did not reach a live SSE checkpoint');
    await viewport(720,800);
    await until(()=>evaluate('innerWidth===720'),'720px meeting viewport did not apply');
    assert(await noOverflow(),'compact meeting caused whole-page horizontal overflow');
    await until(()=>evaluate('(()=>{const roster=document.querySelector(".meeting-left .meeting-roster-list");return roster&&roster.scrollWidth<=roster.clientWidth+2;})()'),'compact meeting roster needs horizontal scrolling');
    await viewport(920,800);

    const typed='来自已安装客户端的验收发言';
    assert(await draft(typed));
    await until(()=>evaluate('document.querySelector('+JSON.stringify(send)+')?.disabled===false'),'meeting composer did not accept input');
    assert(await click(send));
    await until(()=>inFeed(typed),'posted message did not show within the same room');
    const recorded=JSON.stringify(await(await fetch(base+route)).json());
    assert.equal(recorded.split(typed).length,2,'the user gesture persisted a duplicate note');
    const liveNote='来自第二客户端的实时发言';
    const foreign='其他会议不可串入的编号';
    await post('/api/meetings/'+other.id+'/note',{text:foreign});
    await post(route+'/note',{text:liveNote});
    await until(()=>inFeed(liveNote),'second client note did not arrive via the live event stream');
    assert(!(await inFeed(foreign)),'another room leaked into the active chat');

    // Inject a failure on this room's GET only. The real POST and event stream
    // still use the isolated local server and keep the browser document intact.
    const pending='网络闪断不应清除的会议草稿';
    assert(await draft(pending));
    await evaluate('(()=>{const original=window.fetch;const state=window.__meetingProof={original,block:true,hits:0};window.fetch=function(input,options){if(state.block&&String(input)==='+JSON.stringify(route)+'&&(!options?.method||options.method==="GET")){state.hits++;return Promise.resolve(new Response("{}",{status:503}));}return original.apply(this,arguments);};})()');
    const caughtUp='断线期间已在另一端落盘';
    try {
      await post(route+'/note',{text:caughtUp});
      await until(()=>has('[data-meeting-chat][data-stale="true"]'),'meeting did not mark a failed snapshot stale');
      assert(await evaluate('window.__meetingProof.hits>0 && document.querySelector('+JSON.stringify(composer)+')?.value==='+JSON.stringify(pending)),'transient 503 discarded the in-progress draft');
      assert(await evaluate('document.querySelector('+JSON.stringify(send)+')?.disabled===true'),'an old snapshot allowed another POST');
      assert(await inFeed(liveNote),'offline state threw away the last reliable transcript');
    } finally { await evaluate('window.__meetingProof.block=false'); }
    await until(()=>inFeed(caughtUp),'meeting did not catch up automatically after recovery',12000);
    assert.equal(await attr('[data-meeting-chat]','data-stale'),'false');
    assert(await evaluate('document.querySelector('+JSON.stringify(composer)+')?.value==='+JSON.stringify(pending)),'recovery discarded the meeting draft');
    await evaluate('window.fetch=window.__meetingProof.original');
    assert(await visibleTab('协作监控'));
    await until(()=>has('[aria-label="会议编排"]'),'real-time monitor tab did not open');
    await post(route+'/invite',{role:'产品经理',text:'请核对这项离线验收条件'});
    await until(async()=>{const current=await(await fetch(base+route)).json();return current.turns?.some(turn=>turn.lane==='产品经理'&&turn.status==='completed');},'fixture member did not answer');
    await until(()=>has('[aria-label="会议调用"] [data-state="completed"]'),'monitor did not update the finished call');
    assert(await visibleTab('会议讨论'));
    await until(()=>has(feed+' article[data-author="agent"]'),'finished call was not shown as a public discussion reply');
    assert(await evaluate('location.pathname==='+JSON.stringify('/meetings/'+meeting.id)),'the meeting changed after navigating workflow tabs');
    console.log('UI_PAGE_OK meeting-ordered-navigation-live-room-and-stale-draft');
  } catch (error) {failures.push('meeting navigation/live recovery: '+error.message);}
  finally { await viewport(1440,910); }
  try {
    await verifyPmEntry(graphId);
    console.log('UI_PAGE_OK agent-history-to-pm');
  } catch(error) {failures.push('Agent history to PM: '+error.message);}
  try {
    await cdp('Page.navigate',{url:base+'/runs/'+graphId+'?view=graph&node=core'});
    await until(()=>has('[aria-label="关闭节点详情"]'),'reset node detail missing');
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',isComposing:true,bubbles:true,cancelable:true}))`);
    assert(await has('[aria-label="关闭节点详情"]'),'IME Escape unexpectedly closed node detail');
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',ctrlKey:true,bubbles:true,cancelable:true}))`);
    assert(!(await has('dialog.studio-quick-dialog[open]')),'workspace search opened above node detail');
     const direct='[role="dialog"]:has([aria-label="关闭节点详情"])';
     const forbidden=()=>evaluate('Array.from(document.querySelectorAll('+JSON.stringify(direct+' button')+')).some(b=>["预览重置","确认重置","预览重跑","编辑任务"].includes(b.textContent.trim()))');
     assert(!(await forbidden()),'completed read-only node exposed a direct edit/reset/retry command');
     assert(!(await has(direct+' textarea')),'completed node exposed a worker composer');
     const readFacts=async()=>await(await fetch(base+'/api/runs/'+graphId)).json();
     const before=await readFacts();
     assert.equal(before.nodes.find(item=>item.id==='core')?.status,'completed');
     const historyBefore=await fetch(base+'/api/runs/'+graphId+'/nodes/core/events');
     assert.equal(historyBefore.status,200);const prior=await historyBefore.json();
     assert(prior.length>0,'completed node lost its original lifecycle evidence');
     await evaluate('(()=>{const original=window.fetch;window.__completedNodeWrites=0;window.fetch=async(...args)=>{if(new URL(String(args[0]),location.href).pathname.startsWith('+JSON.stringify('/api/runs/'+graphId)+')&&(args[1]?.method??"GET")!=="GET")window.__completedNodeWrites++;return original(...args);};})()');
     assert(await click(direct+' [aria-label="节点详情分区"] button:nth-child(2)'));
     await until(()=>has(direct+' [data-node-call-log]'),'read-only execution records did not load');
     assert(await click(direct+' [aria-label="节点详情分区"] button:nth-child(3)'));
     await until(()=>has(direct+' [aria-label="交付证据"]'),'completed delivery evidence did not load');
     assert(!(await forbidden()),'changing read-only sections exposed a direct mutation');
     assert(await click(direct+' [aria-label="关闭节点详情"]'));
     await until(async()=>!await has(direct),'completed node details did not close');
     const after=await readFacts();
     assert.deepEqual(after.nodes.map(n=>[n.id,n.status]),before.nodes.map(n=>[n.id,n.status]));
     assert.deepEqual(await (await fetch(base+'/api/runs/'+graphId+'/nodes/core/events')).json(),prior,'read-only inspection changed recorded lifecycle evidence');
     assert.equal(await evaluate('window.__completedNodeWrites'),0,'inspection directly wrote to a completed node');
     console.log('UI_PAGE_OK completed-node-readonly-history');
  } catch(error){failures.push('guarded reset: '+error.message); console.log('GUARD_DEBUG', await evaluate('JSON.stringify([location.pathname,location.search,document.body.innerText.slice(-1400)])'));}
  try {
    await cdp('Page.navigate',{url:base+'/runs/'+historyId+'?view=monitor'});
    await until(()=>hasText('成功 400 / 401 次 · 99.8%'),'run history counts were trimmed with the timeline');
    assert(await click('[data-token-usage] summary'));
    await until(()=>hasText('显示 1–50 / 401 次'),'first full-history page missing');
    const controls='[data-token-usage]';
    await button('下一页',controls);
    await until(()=>hasText('显示 51–100 / 401 次'),'full-history next page missing');
    const change=async (index,value)=>await evaluate('(()=>{const s=document.querySelectorAll("[data-token-usage] select")['+index+'];if(!s||!Array.from(s.options).some(o=>o.value==='+JSON.stringify(value)+'))return false;s.value='+JSON.stringify(value)+';s.dispatchEvent(new Event("change",{bubbles:true}));return true;})()');
    assert(await change(0,'archived-provider'));
    await until(async()=>await hasText('显示 1–1 / 1 次') && await hasText('有总量 1/1 次'),'older provider could not be filtered');
    assert(await hasText('已上报总量小计 7'));
    await change(2,'completed');
    await until(()=>hasText('没有符合筛选条件的调用'),'combined result filter fetched inconsistent data');
    console.log('UI_PAGE_OK monitor-full-usage-history');
  } catch(error){failures.push('monitor full history: '+error.message);}
  try {
    const fixtureCall={id:'fixture-live-agent',runId:longId,runTitle:'长链与跨层依赖验收',nodeId:'step13',
      agentId:'claude',agentLabel:'Claude Code',role:'review',status:'running',title:'核验工作流',description:'隔离动效回放',reasoning:{level:'high',label:'高',mode:'fixed'},startedAt:new Date().toISOString()};
    const install=await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
      const nativeFetch=window.fetch;
      const reply=data=>new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});
      window.fetch=async(...args)=>{
        const response=await nativeFetch(...args);
        if (!response.ok) return response;
        const path=new URL(String(args[0]),location.href);
        if(path.pathname===${JSON.stringify('/api/runs/'+longId)}) {
          const run=await response.json();
          const row=run.nodes.find(n=>n.id==='step13');
          for (const node of run.nodes) if (node.agentId==='claude') node.executionModel={reasoning:${JSON.stringify(fixtureCall.reasoning)}};
          if(row){row.status='running';row.startedAt=${JSON.stringify(fixtureCall.startedAt)};}
          return reply(run);
        }
        if(path.pathname==='/api/agents/activity' && path.searchParams.get('runId')===${JSON.stringify(longId)}) {
          const data=await response.json();
          return reply({...data,intervals:[${JSON.stringify(fixtureCall)},...data.intervals]});
        }
        return response;
      };
    })()`});
    try {
      await viewport(1440,960);
      await cdp('Page.navigate',{url:base+'/runs/'+longId+'?view=monitor'});
      const list='.monitor-task-list[data-task-chain]';
      const statusIcon='.monitor-agent-top .monitor-status svg[data-status-icon="running"]';
      await until(()=>has(statusIcon),'running Agent card did not render its status icon');
      await until(()=>has('.monitor-agent-top .reasoning-strength[data-strength="4"]'),'high thinking tier missing from monitor card');
      await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(statusIcon)})).animationName`),'none');
      assert(await evaluate(`document.querySelector(${JSON.stringify(statusIcon)})?.parentElement.textContent.trim().length>0`),'running status lacks text');
      await cdp('Emulation.setEmulatedMedia',{features:[]});
      console.log('UI_PAGE_OK monitor-agent-status-icon-reduced-motion');
      await until(()=>has(list+' [data-task-state="running"]'),'running chain fixture not reached');
      assert.equal(await evaluate('document.querySelectorAll(".monitor-task-list[data-task-chain] button[data-flow-row]").length'),15);
      assert(await evaluate('!document.querySelector(".monitor-task-list[data-task-chain] .monitor-reveal")'));
      await until(()=>evaluate('document.querySelector(".monitor-task-list[data-task-chain]").scrollTop > 0'),'running task list did not follow a later node');
      assert(await evaluate('(()=>{const row=document.querySelector(\'[data-flow-row="task:step13"].monitor-task\');return Boolean(row&&row.closest("li")?.querySelectorAll(".monitor-task-rail-dot").length===1&&!row.querySelector(".monitor-status span,.monitor-task-owner i"));})()'));
      const lane = '.monitor-agent-jobs[data-agent-chain]:has([data-flow-row="task:step13"])';
      await until(()=>evaluate('(()=>{const l=document.querySelector('+JSON.stringify(lane)+');return l?.scrollTop>0&&Boolean(l.querySelector(\'[data-flow-row="task:step13"][aria-current="step"]\'));})()'),'left agent list did not follow the same running task');
      const assigned=await evaluate('Array.from(document.querySelectorAll('+JSON.stringify(lane+' button[data-flow-row^="task:"]')+'),e=>e.dataset.flowRow)');
      // The global queue must contain all 15 nodes, including human approval and the
      // PM-only route. The Claude card must contain exactly its 13 actual agent jobs,
      // never attribute approval or orchestration work to a worker.
      assert.deepEqual(assigned,Array.from({length:13},(_,i)=>'task:step'+(i+1)));
      assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".monitor-task-list[data-task-chain] button[data-flow-row]"),e=>e.dataset.flowRow)'),Array.from({length:15},(_,i)=>'task:step'+(i+1)));
      await evaluate('document.querySelector('+JSON.stringify(lane)+').dispatchEvent(new WheelEvent("wheel",{deltaY:-50,bubbles:true}))');
      await until(()=>evaluate('Boolean(document.querySelector(".monitor-task-list[data-task-chain][data-following=false]")) && document.querySelector('+JSON.stringify(lane)+')?.dataset.following==="false"'),'browsing on the left did not pause shared following');
      await until(()=>evaluate('(()=>{const l=document.querySelector('+JSON.stringify(lane)+');if(!l)return false;const first=l.querySelector(\'[data-flow-row="task:step1"]\');if(!first)return false;const r=first.getBoundingClientRect(),bound=l.getBoundingClientRect();if(l.scrollTop<1||r.top>=bound.top-1&&r.bottom<=bound.bottom+1)return true;l.scrollTo({top:0,behavior:"instant"});return false;})()'),'left history cannot scroll back to the first task');
      await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      assert(await click('.monitor-follow-task'));
      await until(()=>evaluate('document.querySelector(".monitor-task-list[data-task-chain][data-following=true]").scrollTop > 0'),'locate-current did not restore follow');
      await until(()=>evaluate('(()=>{const l=document.querySelector('+JSON.stringify(lane)+');return l?.scrollTop>0&&l?.dataset.following==="true";})()'),'locate-current did not restore the left chain');
      assert(await evaluate('getComputedStyle(document.querySelector(".monitor-task-list [data-task-state=running] .monitor-task-description")).transitionDuration.split(",").every(v=>{const n=parseFloat(v);return n*(v.trim().endsWith("ms")?1:1000)<1;})'));
      await cdp('Emulation.setEmulatedMedia',{features:[]});
      await viewport(1440,960);
      await evaluate('(()=>{const l=document.querySelector(".monitor-task-list[data-task-chain]");const p=document.querySelector(".run-monitor-scroll");p.scrollTop += l.getBoundingClientRect().top-p.getBoundingClientRect().top-260;})()');
      await sleep(420);
      const routeTracers = '.monitor-connection[data-state=running] .monitor-link-tracer';
      assert(await evaluate(`document.querySelectorAll(${JSON.stringify(routeTracers)}).length === document.querySelectorAll('.monitor-connection[data-state=running]').length`),'each running connection needs one tracer');
      assert(await evaluate(`[...document.querySelectorAll(${JSON.stringify(routeTracers)})].every(el=>getComputedStyle(el).animationIterationCount==='infinite')`),'running link motion stopped');
      await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      assert(await evaluate(`[...document.querySelectorAll(${JSON.stringify(routeTracers)})].every(el=>getComputedStyle(el).display==='none')`),'running tracer bypasses reduced motion');
      await cdp('Emulation.setEmulatedMedia',{features:[]});
      const image=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      await writeFile(join(output,'monitor-scroll-chain.png'),Buffer.from(image.data,'base64'));
      console.log('UI_PAGE_OK monitor-task-scroll-chain');
    } finally {await cdp('Page.removeScriptToEvaluateOnNewDocument',{identifier:install.identifier});}
  } catch(error){
    failures.push('monitor task scroll chain: '+error.message);
    console.log('CHAIN_DEBUG', await evaluate(`JSON.stringify([...document.querySelectorAll('[data-task-chain], [data-agent-chain]')].map(el=>({
      following:el.dataset.following, height:el.clientHeight, full:el.scrollHeight, top:el.scrollTop,
      current:el.querySelector('[aria-current=step]')?.dataset.flowRow, rect:el.querySelector('[aria-current=step]')?.getBoundingClientRect().toJSON()
    })))`));
  }
}

if (process.argv.includes('after') && !captureOnly) {
  try {
    await cdp('Page.navigate',{url:base+'/'});
    const drawer='dialog.global-inbox[open]';
    const cta=drawer+' [data-inbox-detail] a';
    await until(()=>has('[aria-label="全局待处理"]'),'inbox launcher unavailable');
    assert(await click('[aria-label="全局待处理"]'));
    const original=await until(()=>evaluate('document.querySelector('+JSON.stringify(cta)+')?.getAttribute("href")'),
      'inbox did not preview its first pending item');
    const title='待办刷新插入专项';
    const next=await fetch(base+'/api/runs',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({title,goal:'准备只有一个任务的离线验收草案',workspaceRoot:project,reviewPlan:true})});
    assert.equal(next.status,201);
    const first=drawer+' .global-inbox-list li:first-child button';
    await until(()=>evaluate('document.querySelector('+JSON.stringify(first)+')?.textContent.includes('+JSON.stringify(title)+')'),
      'newer pending draft was not inserted first',20000);
    assert.equal(await evaluate('document.querySelector('+JSON.stringify(cta)+')?.getAttribute("href")'),original,
      'live reorder silently changed which item the action would open');
    assert(await click(drawer+' [aria-label="关闭待处理"]'));
    console.log('UI_PAGE_OK global-inbox-selection-stability');
  } catch(error) {failures.push('inbox live selection: '+error.message);}
}

if (process.argv.includes('after') && !captureOnly) {
  try {
    await viewport(1440,960);
    await cdp('Page.navigate',{url:base+'/'});
    const session='#studio-navigation .studio-rail-session';
    await until(()=>has(session+' .studio-source-indicator[role=status]'),'sidebar did not render local service status');
    assert(await evaluate('Boolean(document.querySelector("#studio-navigation .studio-rail-session .studio-actor")?.textContent.trim())'));
    assert(!await has('.studio-topbar .studio-source-indicator,.studio-topbar .studio-actor'),'session status duplicated in the top bar');
    await until(()=>has(lopTrigger),'desktop bottom-right Lop missing');
    assert(await oneLop(),'desktop header retained a companion duplicate');
    const pin='.studio-recent-entry button[data-pinned=false]';
    await until(()=>has(pin),'sidebar did not show recent run pin controls');
    const selected=await evaluate('document.querySelector(\'.studio-recent-entry button[data-pinned=false]\').closest(".studio-recent-entry").querySelector("a").getAttribute("href")');
    assert(await click(pin));
    await until(()=>evaluate('document.querySelector(\'.studio-recent-entry button[data-pinned=true]\')?.closest(".studio-recent-entry")?.querySelector("a")?.getAttribute("href")==='+JSON.stringify(selected)), 'pinned run did not move into the pinned group');
    await cdp('Page.navigate',{url:base+'/'});
    await until(()=>evaluate('document.querySelector(\'.studio-recent-entry button[data-pinned=true]\')?.closest(".studio-recent-entry")?.querySelector("a")?.getAttribute("href")==='+JSON.stringify(selected)), 'sidebar did not retain the pinned run after reload');
    assert(await click('.studio-recent-entry button[data-pinned=true]'));
    await until(async()=>!await has('.studio-recent-entry button[data-pinned=true]'),'sidebar did not unpin the selected run');
    console.log('UI_PAGE_OK desktop-rail-status-and-pin');
  } catch(error) {failures.push('desktop rail and pinned run: '+error.message);}
  const companionRunFixture=await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
      const nativeFetch=window.fetch;
      window.fetch=async(...args)=>{
        const response=await nativeFetch(...args);
        if(!response.ok || new URL(String(args[0]),location.href).pathname!==${JSON.stringify('/api/runs/'+insightId)}) return response;
        // The persisted node.start fixture represents an interrupted run on boot.
        // Inject a currently-running snapshot only for this isolated UI check.
        const run=await response.json();
        run.status='running';
        if (new URL(location.href).searchParams.has('p1Canvas')) {
          for (const node of run.nodes) {
            if (node.id==='render') node.status='running';
            if (node.id==='approve') node.status='waiting_approval';
          }
        }
        delete run.recoveryIssue;
        return new Response(JSON.stringify(run),{status:200,headers:{'Content-Type':'application/json'}});
      };
    })()`});
  try {
    await cdp('Page.navigate',{url:base+'/runs/'+insightId+'?view=graph'});
    const companion=lopTrigger;
    await until(()=>has(companion+' .agent-mood[data-mood=running]'),'run companion did not reflect the actual running fixture');
    assert(await oneLop(),'run page retained two Lop launchers');
    assert(await hasText('需求版本'),'run header did not explain the requirements revision');
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    assert.equal(await evaluate('getComputedStyle(document.querySelector("[data-lop-trigger] [data-mood=running] .agent-mood-eyes")).animationName'),'lop-scan','running Lop did not show the focused eye movement');
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    assert(await evaluate('[...document.querySelectorAll("[data-lop-pet] .agent-mood, [data-lop-pet] .agent-mood *")].every(x=>getComputedStyle(x).animationDuration.split(",").every(s=>{const ms=parseFloat(s)*(s.trim().endsWith("ms")?1:1000);return ms<=1}))'),'run companion animated with reduced motion');
    await cdp('Emulation.setEmulatedMedia',{features:[]});
    assert(await click(lopTrigger));
    await until(()=>has('[data-lop-panel] [data-lop-jump="monitor"]'),'Lop did not offer the current monitor directly');
    assert(await evaluate(`(() => {
      const panel=document.querySelector('[data-lop-panel]'), rect=panel.getBoundingClientRect();
      const size=document.querySelector('[data-lop-trigger]').offsetWidth;
      return size>=32 && rect.top>=0 && rect.bottom<=innerHeight && panel.scrollWidth<=panel.clientWidth+1;
    })()`),'Lop size or panel geometry regressed');
    await openLopGuide();
    await until(()=>has('dialog[data-dot-guide][open] [data-guide-jump="monitor"]'),'missing monitor shortcut in guide');
    assert(await click('dialog[data-dot-guide][open] [data-guide-jump="monitor"]'));
    await until(()=>evaluate('new URL(location.href).searchParams.get("view")==="monitor"'),'companion did not open the run monitor');
    await openLopGuide();
    await until(()=>has('dialog[data-dot-guide][open] [data-guide-jump="events"]'),'missing events shortcut in guide');
    assert(await click('dialog[data-dot-guide][open] [data-guide-jump="events"]'));
    await until(()=>evaluate('new URL(location.href).searchParams.get("view")==="events"'),'companion did not open the run events');
    await until(()=>evaluate(`(() => {
      const trigger=document.querySelector('[data-lop-trigger][aria-expanded=false]');
      return !!trigger?.getClientRects().length && !document.querySelector('dialog[open],[aria-modal=true]:not([hidden])')
        && !!document.querySelector('dialog[data-dot-guide] [data-guide-jump=monitor]')
        && !!document.querySelector('#run-panel-events:not([hidden])');
    })()`),'Lop did not become actionable after the guide closed');
    assert(await click(lopTrigger));
    await until(()=>has('[data-lop-panel] [data-lop-jump="monitor"]'),'Lop failed to switch back to monitoring');
    assert(await click('[data-lop-panel] [data-lop-jump="monitor"]'));
    await until(()=>evaluate('new URL(location.href).searchParams.get("view")==="monitor" && !document.querySelector("[data-lop-panel]")'),'direct monitoring action failed');
    console.log('UI_PAGE_OK active-run-companion-and-revision');
    await cdp('Page.navigate',{url:base+'/runs/'+insightId+'?view=graph&p1Canvas=1'});
    const canvasAction=(title,focus=false)=>evaluate("(()=>{const b=[...document.querySelectorAll('.workflow-canvas button')].find(b=>b.textContent.trim()==="+JSON.stringify(title)+"); if(!b)return false; if("+focus+")b.focus(); else b.click(); return true;})()");
    await until(()=>evaluate("document.querySelector('.workflow-graph-header [role=status]')?.textContent.includes('1 个执行中 · 1 个待审批')"),'parallel execution hid the pending approval');
    assert(await canvasAction('定位运行中节点'));
    await until(()=>has('.react-flow__node.selected[data-id=render]'),'running branch could not be located');
    assert(await canvasAction('聚焦依赖链'));
    await until(()=>evaluate("[...document.querySelectorAll('.workflow-canvas button[aria-pressed=true]')].some(b=>b.textContent.trim()==='完整图')"),'dependency focus did not activate');
    assert(await canvasAction('定位待审批节点',true));
    await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',text:' ',windowsVirtualKeyCode:32});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
    await until(()=>has('.react-flow__node.selected[data-id=approve]'),'keyboard could not locate approval from another focused branch');
    assert(await evaluate("document.activeElement?.textContent.trim()==='定位待审批节点'"),'approval locator stole keyboard focus');
    assert(await evaluate("document.querySelector('.workflow-graph-header [role=status]')?.textContent.includes('1 个待审批')"),'approval changed without explicit consent');
    console.log('UI_PAGE_OK canvas-parallel-approval-keyboard');
    assert(await click('[aria-label="返回流程顺序"]'));
    await until(()=>has('[data-sequence-locate=running]'),'sequence omitted the active branch');
    const pendingLocator='[data-sequence-locate=waiting_approval]';
    await until(()=>has(pendingLocator),'sequence omitted the simultaneous approval');
    assert(await evaluate(`(() => {
      const locator=document.querySelector(${JSON.stringify(pendingLocator)});
      locator.focus();
      return document.activeElement===locator;
    })()`),'sequence approval control could not receive keyboard focus');
    await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',text:' ',windowsVirtualKeyCode:32});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
    const approvalCard='.workflow-sequence-card[data-selected=true][data-state=waiting_approval] [data-sequence-task=approve]';
    await until(()=>has(approvalCard),'sequence keyboard missed the pending gate');
    assert(await evaluate('document.activeElement?.matches("[data-sequence-locate=waiting_approval]")'),'sequence locator stole keyboard focus');
    assert(!(await has('[aria-label="关闭节点详情"]')),'merely locating opened the approval');
    assert(await click(approvalCard),'located approval card was not actionable');
    await until(()=>has('[aria-label="关闭节点详情"]'),'the located approval card could not open details');
    assert(await click('[aria-label="关闭节点详情"]'));
    console.log('UI_PAGE_OK canvas-sequence-pending-approval-keyboard');
  } catch(error) {
    await cdp('Emulation.setEmulatedMedia',{features:[]}).catch(()=>{});
    failures.push('active run companion: '+error.message);
  } finally {await cdp('Page.removeScriptToEvaluateOnNewDocument',{identifier:companionRunFixture.identifier});}
  try {
    const catalog=await (await fetch(base+'/api/agents')).json();
    const kiro=catalog.find(agent=>agent.id==='kiro-acp');
    assert(kiro,'Kiro CLI missing from installed agent catalog');
    assert.equal(kiro.transport,'acp');
    assert.equal(kiro.enabled,false,'new CLI must remain opt-in');
    assert.equal((await fetch(base+'/logos/kiro-acp.svg')).headers.get('content-type')?.split(';')[0],'image/svg+xml');
    console.log('UI_PAGE_OK kiro-cli-catalog-opt-in');
  } catch(error) {failures.push('installed Kiro catalog: '+error.message);}
}

if (process.argv.includes('after') && !captureOnly) {
  try {
    const label='隔离网页模型 · 不应出现在本机客户端';
    const added=await fetch(base+'/api/model-providers',{method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({label,protocol:'openai',baseUrl:'http://127.0.0.1:1/v1',model:'offline-fixture'})});
    assert.equal(added.status,200,await added.clone().text());
    const fixture=(await added.json()).find(row=>row.label===label);
    assert(fixture?.id);
    async function catalog(q='') {
      const response=await fetch(base+'/api/agents'+q);
      assert.equal(response.status,200);
      return response.json();
    }
    assert((await catalog()).some(row=>row.id===fixture.id),'runtime catalogue lost saved provider');
    assert((await catalog('?scope=api')).some(row=>row.id===fixture.id));
    assert(!(await catalog('?scope=local')).some(row=>row.id===fixture.id));
    await viewport(1440,960);
    await cdp('Page.navigate',{url:base+'/agents'});
    await until(()=>evaluate('[...document.querySelectorAll("[role=tab]")].find(e=>e.textContent.includes("客户端"))?.id'),'missing client tab');
    const tab=await evaluate('[...document.querySelectorAll("[role=tab]")].find(e=>e.textContent.includes("客户端"))?.id');
    assert(await evaluate('(()=>{const x=document.getElementById('+JSON.stringify(tab)+');if(!x)return false;x.click();return true;})()'));
    await until(()=>has('ul.directory-list > [data-client] [role=switch]'),'local client directory controls missing');
    assert(!await evaluate('document.querySelector("ul.directory-list")?.textContent.includes('+JSON.stringify(label)+')'));
    await cdp('Page.navigate',{url:base+'/settings'});
    const providerRowExpr='[...document.querySelectorAll("[data-provider-panel] .provider-row")].find(e=>e.textContent.includes('+JSON.stringify(label)+'))';
    await until(()=>evaluate('Boolean('+providerRowExpr+')'),'API page omitted saved provider');
    const before=(await catalog('?scope=api')).find(row=>row.id===fixture.id)?.enabled;
    assert.equal(typeof before,'boolean');
    assert(await evaluate('(()=>{const x=('+providerRowExpr+')?.querySelector("[role=switch]"); if (!x || x.disabled) return false; x.click(); return true;})()'));
    await until(async()=> (await catalog('?scope=api')).find(row=>row.id===fixture.id)?.enabled===!before,'API-page switch did not persist');
    await cdp('Page.navigate',{url:base+'/'});
    await until(()=>has('.studio-titlebar .studio-titlebar-drag img'),'missing title-bar branding');
    assert(!await has('#studio-navigation .studio-brand'),'title-bar mascot duplicated in sidebar branding');
    assert(await has('#studio-navigation .studio-nav a[href="/"]'),'home route unavailable from sidebar');
    console.log('UI_PAGE_OK separated-provider-catalog-and-brand');
  } catch(error) {failures.push('separated provider catalog and brand: '+error.message);}
}

if (process.argv.includes('after') && !captureOnly) {
  try {
    await cdp('Page.navigate',{url:base+'/runs/'+longId+'?view=events'});
    const field = 'input[data-event-search],[data-event-search] input';
    const groups = '.event-group summary strong';
    const chooseSearch = term=>evaluate(`(() => {
      const input=document.querySelector(${JSON.stringify(field)});
      if(!input) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(term)});
      input.dispatchEvent(new Event('input',{bubbles:true}));
      return true;
    })()`);
    await until(()=>has(field),'event search control missing');
    assert(await chooseSearch('实施内容安全边界'));
    await until(()=>evaluate(`[...document.querySelectorAll(${JSON.stringify(groups)})].map(el=>el.textContent.trim()).join('|').includes('实施内容安全边界') && document.querySelectorAll(${JSON.stringify(groups)}).length===1`),
      'node title search did not isolate the expected event group');
    assert(await click('[data-event-issues]'));
    await until(()=>evaluate(`[...document.querySelectorAll(${JSON.stringify(groups)})].some(el=>el.textContent.includes('实施内容安全边界'))`),
      'known node failure excluded by issue filter');
    assert(await chooseSearch('建立桌面工程基线'));
    await until(async()=>!(await has(groups)),'success retained under combined issue and search filter');
    console.log('UI_PAGE_OK event-keyword-and-issue-filter');
  } catch(error) {failures.push('search and issues: '+error.message);}
}

if (process.argv.includes('after') && !captureOnly) {
  const install=await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch;
    window.__allowLocalRefresh=false;
    window.__localRefreshCount=0;
    window.fetch=async(...args)=>{
      const path=new URL(String(args[0]),location.href).pathname;
      if(path==='/api/runs' && (args[1]?.method??'GET')==='GET') {
        window.__localRefreshCount++;
        if(!window.__allowLocalRefresh) return new Response('{}',{status:503});
        await new Promise(resolve=>setTimeout(resolve,500));
      }
      return original(...args);
    };
  })()`});
  try {
    await cdp('Page.navigate',{url:base+'/'});
    const trigger=lopTrigger;
    const retry='dialog[data-dot-guide][open] [data-guide-jump="recheck"]';
    await until(()=>evaluate('window.__localRefreshCount>0'),'offline fixture did not intercept the local catalogue');
    await until(()=>has(trigger),'offline Lop trigger missing');
    await openLopGuide();
    await until(()=>has(retry),'offline guide did not offer retry');
    const before=await evaluate('window.__localRefreshCount');
    await evaluate('window.__allowLocalRefresh=true');
    assert(await click(retry));
    await until(()=>evaluate('window.__localRefreshCount>'+JSON.stringify(before)),'retry did not refresh the read-only run catalogue');
    await until(async()=>!await has(retry),'companion did not return to normal after recovery');
    assert.equal(await evaluate('location.pathname'),'/','retry navigated away from the current page');
    console.log('UI_PAGE_OK companion-offline-recheck');
  } catch(error){ failures.push('companion offline recheck: '+error.message); }
  finally { await cdp('Page.removeScriptToEvaluateOnNewDocument',{identifier:install.identifier}); }
}

if (process.argv.includes('after') && !captureOnly) {
  try {
    await cdp('Page.navigate',{url:base+'/'});
    const trigger=lopTrigger;
    const dialog='dialog[data-dot-guide][open]';
    await until(()=>has(trigger),'Lop help launcher missing');
    assert(await oneLop(),'home retained two Lop launchers');
    await evaluate('document.querySelector('+JSON.stringify(trigger)+')?.focus()');
    await openLopGuide();
    await until(()=>has(dialog),'Lop help did not open');
    await recordAx('lop-guide');
    assert(await evaluate('Boolean(document.querySelector("dialog[data-dot-guide][open]")?.contains(document.activeElement))'),'initial focus escaped the guide');
    const topic=(id)=>dialog+' [data-guide-topic="'+id+'"]';
    const link=dialog+' [role="tabpanel"]:not([hidden]) [data-guide-jump="api"]';
    const selected=(id)=>evaluate('document.querySelector('+JSON.stringify(topic(id))+')?.getAttribute("aria-selected")==="true"');
    await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:725,deviceScaleFactor:1,mobile:false});
    try {
      await until(()=>selected('api'),'API should be visible with no expansion click');
      const entrance=dialog+' .dot-guide-head';
      assert.equal(await evaluate('getComputedStyle(document.querySelector('+JSON.stringify(entrance)+'),"::after").animationName'),'lop-signal');
      await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      try { assert.equal(await evaluate('getComputedStyle(document.querySelector('+JSON.stringify(dialog)+')).animationName'),'none'); }
      finally { await cdp('Emulation.setEmulatedMedia',{features:[]}); }
      assert.equal(await evaluate('document.querySelector('+JSON.stringify(link)+')?.getAttribute("href")'),'/settings');
      await evaluate('document.querySelector('+JSON.stringify(topic('api'))+').focus()');
      const key=async(key,code)=>{await cdp('Input.dispatchKeyEvent',{type:'rawKeyDown',key,code:key,windowsVirtualKeyCode:code});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code});};
      await key('ArrowDown',40);
      await until(()=>selected('cli'),'keyboard did not switch to CLI');
      await key('Home',36);
      await until(()=>selected('api'),'keyboard did not return to API');
      await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:680,deviceScaleFactor:1,mobile:false});
      await until(()=>evaluate('Boolean(document.querySelector("dialog[open] select[data-guide-select]")?.getClientRects().length)'),'narrow viewport did not expose the topic selector');
      assert(await evaluate('(()=>{const d=document.querySelector("dialog[data-dot-guide][open]");return d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().right<=innerWidth+1;})()'),'narrow guide overflowed the window');
      await key('Escape',27);
      await until(async()=>!await has(dialog),'Lop help remained open after Escape');
    } finally {await cdp('Emulation.clearDeviceMetricsOverride');}
    assert(await evaluate('document.activeElement?.matches("[data-lop-trigger]")'),'closing the guide did not restore focus');
    await openLopGuide();
    await until(()=>has(link),'Lop help did not reopen on API');
    assert(await click(link));
    await until(()=>evaluate('location.pathname==="/settings"'),'guide did not navigate to web API settings');
    await until(()=>has('[data-provider-panel]'),'web API settings did not render');
    console.log('UI_PAGE_OK lop-help-responsive-keyboard-and-api-jump');
  } catch(error){failures.push('Lop help center: '+error.message);}
}



if (process.argv.includes('after') && !captureOnly) {
  try {
    await cdp('Page.navigate',{url:base+'/'});
    const fixed='.studio-rail-session [data-lop-dock="rail-session"]';
    await until(()=>has(fixed),'Lop was not rendered inside the session footer');
    await evaluate("localStorage.setItem('studio.lop.corner.v1','top-right')");
    await cdp('Page.navigate',{url:base+'/runs'});
    await until(()=>has(fixed),'obsolete drag preference moved Lop');
    await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:725,deviceScaleFactor:1,mobile:false});
    const inSession=()=>evaluate(`(()=>{const b=document.querySelector('[data-lop-trigger]'),r=b.getBoundingClientRect(),footer=b.closest('.studio-rail-session'),rail=footer.getBoundingClientRect();return !!footer.querySelector('.studio-actor')&&!!footer.querySelector('.studio-source-indicator')&&r.x>=rail.left&&r.right<=rail.right+1&&r.y>=rail.top&&r.bottom<=rail.bottom+1&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('[data-lop-trigger]')===b})()`);
    await until(inSession,'Lop was not clickable inside the group and connection footer');
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    assert(await click(lopTrigger));
    await until(()=>has('[data-lop-panel]'),'Lop did not open reminders on click');
    assert(await evaluate("getComputedStyle(document.querySelector('[data-lop-trigger]')).animationName==='lop-present'"),'open gesture missing');
    // Force an overlap even with a wide saved rail; never change the persisted width.
    assert(await evaluate(`(() => {
      const shell=document.querySelector('.studio-shell'), handle=shell.querySelector('.studio-sidebar-splitter');
      const panel=shell.querySelector('[data-lop-panel]'), old=shell.style.getPropertyValue('--studio-preferred-rail');
      try {
        shell.style.setProperty('--studio-preferred-rail','208px');
        const h=handle.getBoundingClientRect(), p=panel.getBoundingClientRect();
        const x=h.left+h.width/2;
        return h.width>0 && x>p.left && x<p.right && getComputedStyle(panel).opacity==='1' &&
          document.elementFromPoint(x+2,p.bottom+4)===handle && [.25,.5,.75].every(t =>
          panel.contains(document.elementFromPoint(x,p.top+p.height*t)));
      } finally { shell.style.setProperty('--studio-preferred-rail',old); }
    })()`),'sidebar splitter intercepted Lop reminder hits');
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:375,deviceScaleFactor:1,mobile:false});
    await until(()=>evaluate("innerWidth===390"),'compact viewport was not ready');
    assert(await evaluate(`(()=>{const d=document.querySelector('[data-lop-panel]'),r=d.getBoundingClientRect();return getComputedStyle(d).animationName==='none'&&r.x>=0&&r.y>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight})()`),'compact/reduced-motion Lop panel was not safe');
    await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:725,deviceScaleFactor:1,mobile:false});
    await until(()=>evaluate("innerWidth===1100"),'wide viewport did not return');
    await evaluate("document.querySelector('.studio-sidebar-splitter').focus()");
    await until(()=>evaluate("!document.querySelector('[data-lop-panel]') && document.activeElement.matches('.studio-sidebar-splitter')"),'keyboard focus on splitter left Lop open');
    assert(await evaluate("(()=>{const h=document.activeElement,r=h.getBoundingClientRect();return document.elementFromPoint(r.left+r.width/2,r.bottom-60)===h})()"),'splitter did not regain hit area');
    console.log('UI_PAGE_OK lop-in-session-footer-and-motion');
  } catch(error) { failures.push('Lop fixed dock: '+error.message); }
  finally {
    await cdp('Emulation.clearDeviceMetricsOverride');
    await cdp('Emulation.setEmulatedMedia',{features:[]});
    await evaluate("localStorage.removeItem('studio.lop.corner.v1')");
  }
}

if (process.argv.includes('after') && !captureOnly) {
   const nodeId='step5';
   const path='/api/runs/'+longId+'/nodes/'+nodeId;
   const before=await (await fetch(base+'/api/runs/'+longId)).json();
   const install=await cdp('Page.addScriptToEvaluateOnNewDocument',{source:'(()=>{const original=window.fetch;window.__receiptReads=0;window.__retryWrites=0;window.fetch=async(...args)=>{const url=new URL(String(args[0]),location.href);if(url.pathname.startsWith('+JSON.stringify('/api/runs/'+longId)+')&&(args[1]?.method??"GET")!=="GET")window.__retryWrites++;if(url.pathname.startsWith('+JSON.stringify(path)+')&&url.pathname.includes("receipts")&&(args[1]?.method??"GET")==="GET")window.__receiptReads++;return original(...args);};})()'});
   try {
     await cdp('Page.navigate',{url:base+'/runs/'+longId+'?view=graph'});
     const action=(label,scope='body')=>evaluate('(()=>{const button=Array.from(document.querySelectorAll('+JSON.stringify(scope+' button')+')).find(e=>e.textContent.trim()==='+JSON.stringify(label)+'&&!e.disabled);if(!button)return false;button.click();return true;})()');
     await until(()=>action('核对失败节点','.run-header-actions'),'failed run did not provide a safe inspection action');
     const detail='[role="dialog"]:has([aria-label="关闭节点详情"])';
     await until(()=>has(detail+' [data-discuss-with-pm]'),'failed node lacks feedback to PM');
     assert(!(await evaluate('Array.from(document.querySelectorAll('+JSON.stringify(detail+' button')+')).some(b=>["预览重跑","确认重跑此节点","预览重置","编辑任务"].includes(b.textContent.trim()))')),'failed node exposed a direct mutation');
     assert(!(await has(detail+' textarea')),'failed node exposed a worker composer');
     const preview=await fetch(base+path+'/retry-preview');
     assert.equal(preview.status,200,'PM lost access to the actual read-only retry evidence endpoint');
     const readback=await preview.json();
     assert.equal(typeof readback.allowed,'boolean','retry evidence lacked its admission result');
     assert(await click(detail+' [aria-label="节点详情分区"] button:nth-child(2)'));
     await until(()=>action('操作回执',detail),'failed node read-only operation receipts missing');
     const receipts='dialog[data-node-retry-receipts][open]';
     await until(()=>has(receipts),'operation receipts did not open');
     await until(()=>evaluate('window.__receiptReads>=1'),'operation receipt GET was not requested');
     await until(()=>action('刷新回执',receipts),'operation receipt refresh missing');
     await until(()=>evaluate('window.__receiptReads>=2'),'receipt refresh failed to request read-only evidence');
     assert(await action('关闭',receipts));await until(async()=>!await has(receipts),'receipt dialog did not close');
     assert(await click(detail+' [data-discuss-with-pm]'));
     await until(()=>has('[data-flow-dialogue] [data-pm-task="step5"]'),'failed-node feedback lost task scope');
     assert(await has('[data-flow-dialogue] textarea'));
     assert(await has('[data-flow-dialogue] [aria-label="发送给编排器"]'),'failed node led to a non-PM composer');
     assert.equal(await evaluate('window.__retryWrites'),0,'inspecting and refreshing evidence triggered a direct retry/edit request');
     const after=await (await fetch(base+'/api/runs/'+longId)).json();
     assert.deepEqual(after.nodes.map(n=>[n.id,n.status]),before.nodes.map(n=>[n.id,n.status]),'read-only evidence inspection changed node facts');
     assert(await click('[data-flow-dialogue] [aria-label="关闭编排器对话"]'));
     console.log('UI_PAGE_OK interrupted-artifact-and-pm-evidence-readonly');
   } catch(error){failures.push('interrupted artifact read-only preview: '+error.message);}
   finally { await cdp('Page.removeScriptToEvaluateOnNewDocument',{identifier:install.identifier}); }
 }

if (process.argv.includes('after') && !captureOnly) {
  const failure={id:'fixture-lop-call',runId:longId,nodeId:'step5',agentId:'claude',finishedAt:new Date().toISOString()};
  const install=await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch;window.__lopReads=0;
    window.fetch=(...args)=>{
      const path=new URL(String(args[0]),location.href).pathname;
      if(path!=='/api/agents/recent-failures')return original(...args);
      window.__lopReads++;
      return Promise.resolve(new Response(JSON.stringify({failures:[${JSON.stringify(failure)}]}),{headers:{'content-type':'application/json'}}));
    };
  })()`});
  try {
    const pet='[data-lop-pet] [data-lop-trigger]';
    const failureLink='[data-lop-panel] [data-lop-jump="failure"]';
    await cdp('Page.navigate',{url:base+'/'});
    await until(()=>has(pet),'live workbench did not provide Lop');
    await until(()=>evaluate('window.__lopReads > 0'),'Lop did not read the failure summary');
    assert(await evaluate('!document.querySelector("[data-lop-panel]") && !document.querySelector(".lop-whisper")?.textContent.trim()'),'initial snapshot unexpectedly opened a reminder');
     await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
     await viewport(390, 375);
     try {
       await until(()=>has('[data-lop-trigger] [data-failure]'),'compact Lop lost the error badge');
       assert(await evaluate('(()=>{const pet=document.querySelector("[data-lop-trigger]");const face=pet.querySelector(".agent-mood");const eyes=face.querySelector(".agent-mood-eyes");const badge=pet.querySelector("[data-failure]").getBoundingClientRect();return face.dataset.lopFace==="dock"&&!face.querySelector(".lop-paws,.lop-cheeks")&&face.querySelectorAll(".lop-mouth").length===1&&eyes.getBoundingClientRect().top>=badge.bottom&&getComputedStyle(face).animationName==="none";})()'),
         'compact/reduced Lop obscures its eyes or lost its single static face');
       console.log('UI_PAGE_OK lop-action-pose-compact-reduced-motion');
     } finally {
       await cdp('Emulation.clearDeviceMetricsOverride');
       await cdp('Emulation.setEmulatedMedia',{features:[]});
     }

    await openLopGuide();
    await until(()=>has('dialog[data-dot-guide][open]'),'help modal did not open for overlap check');
    assert(await evaluate('!document.querySelector("[data-lop-pet]")?.getClientRects().length'),'Lop should move out of the way of an active modal');
    await cdp('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until(()=>evaluate('Boolean(document.querySelector("[data-lop-trigger]")?.getClientRects().length)'),'Lop did not return after the modal closed');
    assert(await click(pet));
    await until(()=>has(failureLink),'Lop did not render the structured call failure');
    assert(await evaluate('Boolean(document.querySelector(\'[data-lop-panel] [data-lop-jump="pending"], [data-lop-panel] [data-lop-jump="inbox"]\'))'),'Lop lost its inbox entry');
    const target=await evaluate('document.querySelector('+JSON.stringify(failureLink)+')?.getAttribute("href")');
    assert.equal(new URL(target,base).pathname,'/runs/'+longId);
    assert(await click(failureLink));
    await until(()=>evaluate('location.pathname==='+JSON.stringify('/runs/'+longId)+'&&new URLSearchParams(location.search).get("view")==="events"'),'Lop failure did not reach the event stream');
    await cdp('Page.navigate',{url:base+'/?demo=1'});
    await until(()=>evaluate('location.search.includes("demo=1")'),'demo navigation did not finish');
    await until(()=>has(pet),'demo lost the only Lop help entry');
    assert(await oneLop(),'demo retained two Lop launchers');
    assert(await click(pet));
    await until(()=>has(lopGuideEntry),'demo did not offer the manual');
    assert(!(await has(failureLink)) && !(await has('[data-lop-panel] [data-lop-jump="inbox"]')),'demo displayed live alerts');
    assert.equal(await evaluate('window.__lopReads'),0,'demo queried the live failure feed');
    await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:375,deviceScaleFactor:1,mobile:false});
    try {
      assert(await evaluate('Boolean(document.querySelector("[data-lop-trigger]")?.getClientRects().length)'),'short window hid the sole help entry');
      await openLopGuide();
      assert(await evaluate('Boolean(document.querySelector("dialog[open] select[data-guide-select]")?.getClientRects().length)'),'short demo guide did not fit its compact mode');
    } finally {await cdp('Emulation.clearDeviceMetricsOverride');}
    console.log('UI_PAGE_OK lop-pet-structured-failure-and-inbox');
  } catch(error){ failures.push('Lop notification pet: '+error.message); }
  finally { await cdp('Page.removeScriptToEvaluateOnNewDocument',{identifier:install.identifier}); }
}


if (process.argv.includes('after') && process.env.WORKFLOW_CANVAS_CAPTURE_ONLY !== '1') {
  try {
    await cdp('Page.navigate',{url:base+'/'});
    const nav='nav a[href="/preview"]';
    await until(()=>has(nav),'app preview sidebar entry missing');
    assert(await click(nav));
    await until(()=>has('select[data-preview-run] option[value="'+archiveRun+'"]'),'run selector fixture missing');
    assert(await evaluate('(()=>{const s=document.querySelector("select[data-preview-run]"); s.value='+JSON.stringify(archiveRun)+'; s.dispatchEvent(new Event("change",{bubbles:true})); return true;})()'));
    await until(()=>has('a[data-preview-files]'),'run source tab missing');
    assert(await click('a[data-preview-files]'));
    await until(()=>has('[data-delivery-library] [data-delivery-item]'),'published deliveries not rendered');
    assert(!(await hasText('巡点 · 拒绝候选')),'failed candidate appeared in published library');
    const selectorFor=(title)=>'Array.from(document.querySelectorAll("[data-delivery-item]")).find(row=>row.textContent.includes('+JSON.stringify(title)+'))';
    const hasRow=(title)=>evaluate('Boolean('+selectorFor(title)+')');
    assert(await hasRow('巡点 · 离线提交'),'verified fixture missing');
    assert(await hasRow('巡点 · 旧校验'),'stale evidence fixture missing');
    assert(await click('[data-delivery-filter=stale]'));
    await until(()=>hasRow('巡点 · 旧校验'),'stale filter did not include older proof');
    assert(!(await hasRow('巡点 · 离线提交')),'valid proof leaked into stale filter');
    assert(await click('[data-delivery-filter=all]'));
    assert(await evaluate('(()=>{const input=document.querySelector("[data-delivery-library] input[type=search]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"离线提交"); input.dispatchEvent(new Event("input",{bubbles:true}));return true;})()'));
    await until(async()=>await hasRow('巡点 · 离线提交') && !(await hasRow('巡点 · 旧校验')),'delivery title search did not isolate the row');
    assert(await evaluate('(()=>{const summary=document.querySelector("[data-delivery-item] > summary"); summary?.focus(); return document.activeElement===summary;})()'));
    await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',text:' ',windowsVirtualKeyCode:32});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
    await until(()=>has('[data-delivery-item][open]'),'delivery disclosure did not activate by keyboard');
    const evidence='[data-delivery-item] [data-delivery-jump=evidence]';
    await until(()=>evaluate('Boolean(document.querySelector('+JSON.stringify(evidence)+')?.getClientRects().length)'),'no evidence link from opened delivery');
    const exact=await evaluate('document.querySelector('+JSON.stringify(evidence)+').getAttribute("href")');
    const pointer=new URL(exact,base);
    assert.equal(pointer.pathname,'/runs/'+archiveRun);
    assert.equal(pointer.searchParams.get('node'),'published');
    assert.equal(pointer.searchParams.get('expectedCommit'),archiveCommit);
    assert.equal(pointer.searchParams.get('expectedRevision'),archiveRevision);
    assert(await click(evidence));
    await until(()=>has('[aria-label="交付证据"]:not([hidden])'),'latest verified evidence did not open');
    const visibleProof='[aria-label="交付证据"]:not([hidden]) [data-artifact-verification="passed"]';
    await until(()=>has(visibleProof),'current version was not classified as an actual rule pass');
    assert(await click(visibleProof+' details > summary'),'could not expand rule evidence');
    await until(()=>hasText('report.json'),'correct report did not appear after expanding the receipt');
    assert(await click('[aria-label="交付证据"] a[href*="deliveryNode"]'));
    await until(()=>has('[data-delivery-review][open]'),'pinned evidence did not open the review desk');
    assert.equal(await evaluate('new URLSearchParams(location.search).get("expectedCommit")'),archiveCommit);
    assert.equal(await evaluate('new URLSearchParams(location.search).get("expectedRevision")'),archiveRevision);
    pointer.searchParams.set('expectedCommit','b'.repeat(40));
    await cdp('Page.navigate',{url:pointer.toString()});
    await until(()=>has('[data-delivery-mismatch]'),'stale library link did not show version mismatch');
    assert(!(await has('[aria-label="交付证据"]:not([hidden])')),'stale archive link displayed another version as its own');
    console.log('UI_PAGE_OK delivery-library-filter-search-version-guard');
  } catch(error) { failures.push('delivery library: '+error.message); }
}

if (process.argv.includes('after') && process.env.WORKFLOW_CANVAS_CAPTURE_ONLY !== '1') {
  try {
    await cdp('Page.navigate',{url:base+'/deliveries?runId='+previewRun+'&files=1'});
    await until(()=>evaluate('location.pathname==="/preview"'),'legacy source route did not redirect to preview');
    const row='[data-delivery-item]';
    const findRow='[...document.querySelectorAll('+JSON.stringify(row)+')].find(row=>row.textContent.includes("巡点 · 可核对网页"))';
    await until(()=>evaluate('Boolean('+findRow+')'),'real Git publication not shown in archive');
    assert(await evaluate('Boolean(('+findRow+').querySelector("summary").click() || true)'));
    const jump='[data-delivery-item][open] [data-delivery-jump="workbench"]';
    await until(()=>has(jump),'published delivery did not link to the artifact workbench');
    const destination=new URL(await evaluate('document.querySelector('+JSON.stringify(jump)+').getAttribute("href")'),base);
    assert.equal(destination.searchParams.get('expectedCommit'),previewCommit);
    assert.equal(destination.searchParams.get('expectedRevision'),previewRevision);
    assert(await click(jump));
    const pane='[data-artifact-workbench]';
    await until(()=>has(pane+' [data-artifact-path="index.html"]'),'immutable file list did not render');
    assert(!(await has(pane+' [data-artifact-path="outside-delivery.txt"]')),'unlisted file leaked into workbench');
    assert(!(await has(pane+' iframe')),'preview started without a human click');
    assert(await click(pane+' [data-artifact-path="index.html"]'));
    const source=pane+' [data-artifact-source]';
    await until(()=>evaluate('document.querySelector('+JSON.stringify(source)+')?.textContent.includes("巡点交付版 · 网页实机验证")'),'literal committed HTML not shown as code');
    assert(!(await hasText('只在工作树里的未发布文字')),'uncommitted content replaced the published Git blob');
    assert(!(await has(source+' h1')),'source code interpreted as workbench HTML');
    const toggle=pane+' [data-artifact-preview]';
    assert(await click(toggle));
    const frame=pane+' iframe[title="已发布页面的隔离预览"]';
    await until(()=>has(frame),'explicit static preview did not open');
    await until(()=>evaluate('document.querySelector('+JSON.stringify(frame)+')?.contentDocument===null'),'preview frame did not become opaque');
    assert(await evaluate('(()=>{const f=document.querySelector('+JSON.stringify(frame)+');return f.getAttribute("sandbox")==="" && f.srcdoc.includes("巡点交付版 · 网页实机验证") && f.srcdoc.includes("<summary>现场检查项</summary>") && !f.srcdoc.includes("只在工作树里的未发布文字") && f.contentDocument===null;})()'),'published preview unpinned or iframe not isolated');
    // Opaque iframe requests may be reported on a separate Chromium debugging
    // target. Check the installed frame and live asset listener here; the
    // independent browser smoke observes Chromium's actual stylesheet request.
    const doc=await evaluate('document.querySelector('+JSON.stringify(frame)+')?.srcdoc');
    const asset=doc?.match(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/layout\.css/)?.[0];
    assert(asset,'isolated preview did not reference the pinned stylesheet');
    const loadStyle=()=>fetch(asset,{headers:{'Sec-Fetch-Dest':'style'}});
    const style=await loadStyle();
    assert.equal(style.status,200);
    assert.equal(await style.text(),previewCss);
    assert(await click(toggle));
    await until(async()=>!(await has(frame)),'static preview stayed mounted after close');
    await until(async()=>{try { await loadStyle(); return false; } catch { return true; }},'preview asset listener was not released');
    assert(await click(pane+' [data-artifact-review]'));
    await until(()=>has('[data-delivery-review][open]'),'could not return to this version’s review');
    assert.equal(await evaluate('new URLSearchParams(location.search).get("expectedRevision")'),previewRevision);
    destination.searchParams.set('expectedRevision','mismatched-fixture');
    await cdp('Page.navigate',{url:destination.toString()});
    await until(()=>has(pane+' [data-artifact-state="stale"]'),'old version did not produce a clear stale state');
    assert(!(await has(pane+' [data-artifact-source], '+pane+' iframe')),'stale workbench exposed a different snapshot');
    console.log('UI_PAGE_OK artifact-workbench-pinned-git-code-preview-review');
  } catch(err) { failures.push('artifact workbench: '+err.message); }


  try {
    await cdp('Page.navigate',{url:base+'/runs/'+compareCurrent+'?view=graph'});
    const entry='[data-run-compare-entry]';
    await until(()=>has(entry),'new read-only comparison is not reachable from run detail');
    assert(await evaluate('document.querySelector('+JSON.stringify(entry)+')?.getAttribute("href")==='+JSON.stringify('/runs/'+compareCurrent+'/compare?baseline='+compareBase)));
    assert(await click(entry));
    const ready='[data-run-comparison] [data-comparison-state="ready"]';
    await until(()=>has(ready),'recorded parent did not load in comparison');
    await recordAx('run-comparison');
    const row=(id,match)=>'[data-comparison-row="'+id+'"][data-comparison-match="'+match+'"]';
    for(const test of [['stable','changed'],['old','removed'],['next','added']])
      assert(await has(row(...test)),'missing comparison row '+test.join(':'));
    await viewport(720,800);
    await until(()=>evaluate('innerWidth===720'),'compare compact viewport not active');
    assert(await noOverflow(),'run comparison overflowed compact window');
    assert(await click('[data-comparison-swap]'));
    await until(()=>has(row('old','added')),'swapping scope did not swap before/after changes');
    assert(await has(row('next','removed')));
    assert(await evaluate('location.pathname==='+JSON.stringify('/runs/'+compareBase+'/compare')));
    await cdp('Page.navigate',{url:base+'/runs/'+compareCurrent+'/compare?baseline='+graphId});
    const unavailable='[data-run-comparison] [data-comparison-state="unavailable"]';
    await until(()=>has(unavailable),'unrelated historical ID was not rejected');
    assert(!(await has(ready+', [data-comparison-row]')),'unrelated link showed comparison facts');
    console.log('UI_PAGE_OK run-comparison-related-version-swap-and-unavailable');
  } catch(err) { failures.push('run comparison: '+err.message); }
  finally { await cdp('Emulation.clearDeviceMetricsOverride'); }

  try {
    const api='/api/runs/'+recoveryRun;
    const getEvents=async()=>await(await fetch(base+api+'/events')).text();
    const journal=await getEvents();
    await cdp('Page.navigate',{url:base+'/runs/'+recoveryRun+'?view=graph'});
    const recoveryEntry='[data-run-recovery-entry]';
    await until(()=>has(recoveryEntry),'the failed run lacks a recovery workbench entry');
    assert(await click(recoveryEntry));
    const workbench='[data-recovery-workbench]';
    const ready=workbench+' [data-recovery-state="ready"]';
    await until(()=>has(ready),'recovery did not open on recorded tasks');
    await recordAx('recovery-workbench');
    const blocker='[data-recovery-blocker="failed-core"]';
    const direct='[data-recovery-affected="blocked-direct"][data-recovery-depth="direct"]';
    const downstream='[data-recovery-affected="blocked-transitive"][data-recovery-depth="transitive"]';
    const independent='[data-recovery-independent="parallel-safe"]';
    for(const selector of [blocker,direct,downstream,independent]) assert(await has(selector),'recovery did not distinguish '+selector);
    assert(!(await has('[data-recovery-affected="parallel-safe"], [data-recovery-affected="already-complete"]')),
      'the recovery view overstated the failed task’s impact');
    const link=blocker+' [data-recovery-failure]';
    const href=await evaluate('document.querySelector('+JSON.stringify(link)+')?.getAttribute("href")');
    const dest=new URL(href,base);
    assert.equal(dest.pathname,'/runs/'+recoveryRun);
    assert.equal(dest.searchParams.get('failedNode'),'failed-core');
    assert.equal(dest.searchParams.get('focus'),'failure');
    await viewport(720, 800);
    await until(()=>evaluate('innerWidth===720'),'recovery compact viewport did not activate');
    assert(await noOverflow(),'recovery view overflowed the compact viewport');
    assert(await click('[data-recovery-filter="failed-core"]'));
    await until(()=>has('[data-recovery-clear]'),'recovery did not let a user clear the blocker filter');
    assert(await has(direct) && await has(downstream),'filtered cause lost its dependency chain');
    assert(await click('[data-recovery-clear]'));
    await until(()=>has(independent),'clearing the recovery focus lost the parallel work');
    assert.equal(await getEvents(),journal,'read-only recovery view changed the run journal');
    await cdp('Page.navigate',{url:base+'/runs/'+recoveryRun+'/recovery?demo=1'});
    await until(()=>has(workbench+' [data-recovery-state="demo"]'),'demo recovery did not show a no-local-data state');
    assert(!(await has(blocker+','+direct)),'demo leaked the local recovery report');
    console.log('UI_PAGE_OK recovery-workbench-impact-and-readonly-evidence');
  } catch(err) { failures.push('recovery workbench: '+err.message); }
  finally { await cdp('Emulation.clearDeviceMetricsOverride'); }
  try {
    await cdp('Page.navigate',{url:base+'/runs/'+toolAuditRun+'?view=events'});
    await until(()=>has('[data-event-tools]'),'event stream tool view missing');
    assert(await click('[data-event-tools]'));
    const completed='[data-tool-event="tool_completed"] > summary';
    const toolSummary='[...document.querySelectorAll('+JSON.stringify(completed)+')].find(s=>s.textContent.includes("Get-Content"))';
    await until(()=>evaluate('Boolean('+toolSummary+')'),'safe verb not rendered for the admitted tool call');
    assert(await evaluate('(()=>{const item='+toolSummary+'; const group=item.closest(".event-group"); if(group&&!group.open)group.querySelector(":scope>summary").click(); item.click(); return true;})()'));
    await until(()=>evaluate('[...document.querySelectorAll("[data-tool-detail]")].some(p=>p.getClientRects().length && p.textContent.includes("Get-Content"))'),'safe command evidence not expanded');
    const codexSummary='[...document.querySelectorAll('+JSON.stringify(completed)+')].find(s=>s.textContent.includes("git status"))';
    await until(()=>evaluate('Boolean('+codexSummary+')'),'Codex tool action was missing or incorrectly attributed to the other call');
    assert(await evaluate('(()=>{const item='+codexSummary+'; const group=item.closest(".event-group"); if(group&&!group.open)group.querySelector(":scope>summary").click(); item.click(); return true;})()'));
    await until(()=>evaluate('[...document.querySelectorAll("[data-tool-detail]")].some(p=>p.getClientRects().length && p.textContent.includes("git status") && p.textContent.includes("237") && [...p.querySelectorAll("dt")].some(x=>x.textContent.includes("退出码") && x.nextElementSibling?.textContent==="0"))'),'reported tool duration or zero exit code was not shown');
    const oldSummary='[...document.querySelectorAll('+JSON.stringify(completed)+')].find(s=>s.textContent.includes("Bash"))';
    assert(await evaluate('Boolean(('+oldSummary+')?.click() || '+oldSummary+')'));
    await until(()=>evaluate('[...document.querySelectorAll("[data-tool-missing]")].some(x=>x.getClientRects().length)'),'older tool event implied details that were never collected');
    assert(!(await hasText('OLDER_PRIVATE_MARKER_FIXTURE')),'untrusted old tool payload leaked into UI');
    console.log('UI_PAGE_OK tool-stream-public-evidence-and-honest-missing');
  } catch(err) { failures.push('tool stream details: '+err.message); }
}
if (process.argv.includes('ui-inventory') && !captureOnly) {

  try {
    await cdp('Page.navigate',{url:base+'/'});
    await until(()=>has('nav[aria-label="主导航"] [aria-current="page"]'),'home navigation missing for contrast check');
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'},{name:'prefers-reduced-motion',value:'reduce'}]});
    for(const width of [1440,720]) {
      await viewport(width,860);
      await until(()=>evaluate('innerWidth==='+width+'&&matchMedia("(forced-colors: active)").matches'),'contrast viewport not active');
      await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      const state=await evaluate("(() => {\n const el=document.querySelector('nav[aria-label=\"主导航\"] [aria-current=\"page\"]');\n if(!el)return null;\n el.focus();\n const r=el.getBoundingClientRect(),s=getComputedStyle(el),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);\n return {w:r.width,h:r.height,focused:el===document.activeElement,hit:el.contains(hit),outline:s.outlineStyle};\n})()");
      assert(state && state.focused && state.hit && state.w>=24 && state.h>=24 && state.outline!=='none',
        'active navigation lost focus, minimum target or hit test in forced colors at '+width+': '+JSON.stringify(state));
      assert(await noOverflow(),'forced-colors workbench overflowed the window');
    }
    console.log('UI_PAGE_OK titlebar-nav-keyboard-forced-colors');
    await viewport(1440,960);
    await cdp('Page.navigate',{url:base+'/runs/'+longId+'?view=graph'});
    await until(()=>has('.workflow-minimap .react-flow__minimap-node'),'high-contrast mini-map missing');
    assert(await evaluate(`(() => {
      const svg=document.querySelector('.workflow-minimap'), item=svg?.querySelector('.react-flow__minimap-node'), mask=svg?.querySelector('.react-flow__minimap-mask');
      const swatch=document.createElement('span');
      swatch.style.color='CanvasText'; swatch.style.backgroundColor='Canvas'; document.body.append(swatch);
      try {
        const theme=getComputedStyle(swatch);
        return Boolean(item && mask && getComputedStyle(item).fill===theme.color &&
          getComputedStyle(mask).fill===theme.backgroundColor);
      } finally { swatch.remove(); }
    })()`),'minimap did not use system colors in forced-colors mode');
    console.log('UI_PAGE_OK graph-minimap-system-colors');

  } catch(err) { failures.push('forced-colors keyboard: '+err.message); }
  finally {
    await cdp('Emulation.clearDeviceMetricsOverride');
    await cdp('Emulation.setEmulatedMedia',{features:[]});
  }
}
console.log('PAGE_ERRORS',JSON.stringify(failures),JSON.stringify(errors));
if(failures.length||errors.length)process.exitCode=1;
else console.log('DESKTOP_UI_SMOKE_OK');
  }
  }
} finally {
  ws?.close();
  if(e.exitCode===null)e.kill();

  await sleep(550);
  for(const pid of [browserServer]) if(Number.isInteger(pid)) {
    try {process.kill(pid);}catch{}
  }
  const abs = await realpath(temp), baseTemp = await realpath(tmpdir());
  if(dirname(abs).toLowerCase()===baseTemp.toLowerCase() && /^workflow-ui-check-[a-z\d]+$/i.test(abs.slice(baseTemp.length+1))) await rm(abs,{recursive:true,force:true,maxRetries:4,retryDelay:200}).catch(()=>{});
}
