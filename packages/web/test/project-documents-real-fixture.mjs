/** Isolated Fastify + real meeting delivery/storage. Only model transport is scripted.
 * Run with: node --import tsx packages/web/test/project-documents-browser.mjs --real
 * Never connects to a user's existing service, profiles, meeting or provider. */
import assert from 'node:assert/strict';
import {mkdtemp,realpath,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import * as sample from './enterprise-demo-source.mjs';

export async function startDocumentFixture(webRoot,{buildApp:providedBuildApp,enterprise=false}={}){
  const parent=await realpath(tmpdir()),root=await realpath(await mkdtemp(join(parent,'workflow-reader-contract-')));
  assert.equal(dirname(root),parent);assert(basename(root).startsWith('workflow-reader-contract-'));
  const workspaceRoot=join(root,'project'),dir=join(root,'runtime');
  const vars={AGENT_RUNNER:'mock',AGENT_WORKSPACE:'temp',AGENT_DATA_DIR:dir,AGENT_WORKTREE_DIR:join(root,'worktrees'),AGENT_ARTIFACT_DIR:join(root,'artifacts'),AGENT_TARGET_DIR:workspaceRoot};
  const prev=Object.fromEntries(Object.keys(vars).map(k=>[k,process.env[k]]));
  Object.assign(process.env,vars);
  const chairGoal=enterprise?sample.goal:'让值班同学在没有网络时也能办理借还。';
  const techMarker=enterprise?sample.techMarker:'同步账本后核对借阅编号';
  const receiptMarker='只在独立回执内记录的试读标识。';
  const modelCalls=[]; const reply=x=>({ok:true,exitCode:0,output:JSON.stringify(x)});
  const runner={async run(req){
    const prompt=req.prompt??req.stdin??req.argv.join(' ');
    if(enterprise&&prompt.startsWith('WORKFLOW_MEETING_INDEPENDENT_JSON')){modelCalls.push('independent');const c=JSON.parse(prompt.split('\n').at(-1));return reply({approach:'先保留未确认的借阅天数和续借规则。'+receiptMarker,findings:c.role.name==='柜台负责人'?[{title:'借阅规则待确认',question:'允许借阅多少天、续借几次？',kind:'human',impact:'blocking',criterion:'委托方确认借阅规则',evidenceIds:['agenda']}]:[]});}
    if(enterprise&&prompt.startsWith('WORKFLOW_MEETING_TRIAGE_JSON')){modelCalls.push('triage');return reply({groups:[{sourceIds:['R1-1'],title:'借阅规则确认',question:'允许借阅多少天、续借几次？'}]});}
    if(enterprise&&prompt.startsWith('WORKFLOW_MEETING_DELIVERY_JSON')){modelCalls.push('chair');const c=JSON.parse(prompt.split('\n').at(-1));return reply(sample.enterpriseDemo(c.issues));}
    if(prompt.startsWith('WORKFLOW_MEETING_INDEPENDENT_JSON')){modelCalls.push('independent');return reply({approach:'先做到柜台借还。'+receiptMarker,note:{suggestion:'先做到柜台借还。'},findings:[]});}
    if(prompt.startsWith('WORKFLOW_MEETING_DELIVERY_JSON')){modelCalls.push('chair');return reply({summary:'离线借还工作台。',scope:['柜台办理借出和归还','随时查看已借图书的到期日','可读入图书清单（CSV 表格）'],exclusions:['线上预约'],userFlows:['查找图书 → 登记借出 → 查看到期日'],architecture:['本地登记'],rollout:['验收两次借阅'],
      tasks:[{id:'T0',title:'建好基础书目',stage:'准备',owner:'资料管理员',objective:'先登记可借图书',steps:['录入一册图书'],dependsOn:[],artifacts:['基础书目清单'],acceptance:[{procedure:'用书名检索已登记的书',expected:'显示书架位置'}],state:'ready'},
        {id:'T1',title:'搭建柜台借还工作台',stage:'办理借还',owner:'柜台负责人',objective:'归还后清账',steps:[techMarker],dependsOn:['T0'],artifacts:['柜台借还工作台'],acceptance:[{procedure:'归还图书',expected:'图书恢复可借'}],state:'ready'},
        {id:'T2',title:'准备到期提醒清单',stage:'办理借还',owner:'资料管理员',objective:'按日期查到期书目',steps:['从书目生成清单'],dependsOn:['T0'],artifacts:['到期清单'],acceptance:[{procedure:'打开到期清单',expected:'能找到对应书目'}],state:'ready'},
        {id:'T3',title:'柜台交接试用',stage:'交接',owner:'独立验收员',objective:'核对柜台借还与到期提醒',steps:['按交接单逐项核对'],dependsOn:['T1','T2'],artifacts:['柜台交接单'],acceptance:[{procedure:'用同一本书完成借出、查到期日和归还',expected:'工作台与清单中的记录一致'}],state:'ready'}],
      reader:{goal:chairGoal,scope:['柜台借出和归还'],excluded:['不做线上预约'],journey:['查找图书','登记借出','查看到期日'],flow:{source:1,steps:['查找图书','登记借出','查看到期日']},examples:[{taskId:'T1',artifact:1,check:1}],experience:['先显示上次归还的书。'],milestones:[{label:'第一次试用',outcome:'值班同学能完成一次借还。',taskIds:['T1']}],delivery:['可离线使用的借阅工作台']}});}
    throw Error('Unexpected transport, no real model is enabled');
  }};
  let ctx;
  const close=async()=>{try{ctx?.app.server.closeAllConnections();await ctx?.app.close();}finally{for(const k of Object.keys(vars)){if(prev[k]===undefined)delete process.env[k];else process.env[k]=prev[k];}
    const target=await realpath(root).catch(()=>null);if(target===root&&dirname(root)===parent&&basename(root).startsWith('workflow-reader-contract-'))await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});}};
  try{
    await mkdir(workspaceRoot);await mkdir(dir,{recursive:true});
    const buildApp=providedBuildApp??(await import('../../server/src/app.ts')).buildApp;
    ctx=await buildApp({logPath:join(dir,'events.jsonl'),logger:false,webRoot,runner});
    const requests=[];ctx.app.addHook('onRequest',async(request)=>{if(request.method!=='GET'&&request.method!=='HEAD')requests.push(request.method+' '+request.url.split('?')[0]);});
    const actor={agentId:'codex',model:'offline-fixture'};
    const roles=['柜台负责人','独立验收员'].map(name=>({...actor,name,responsibility:'核对借阅和归还',prompt:'只审查本次离线试读。'}));
    const r=await ctx.app.inject({method:'POST',url:'/api/meetings',payload:{title:enterprise?sample.title:'社区图书角 · 借还登记',agenda:enterprise?'规划真实的校园智慧图书馆离线借阅与运营；业务规则须经委托方确认。':'建立本地借还登记流程',mode:'manual',host:actor,roles,workspaceRoot}});
    assert.equal(r.statusCode,201,r.body);const id=r.json().id,api='/api/meetings/'+id;
    await ctx.app.inject({method:'POST',url:api+'/discuss'});
    let room;
    for(let t=0;t<100;t++){room=(await ctx.app.inject({url:api})).json();if(room.status==='complete')break;await sleep(100);}
    assert.equal(room.status,'complete',JSON.stringify(room.error));assert.equal(room.runHandoff,enterprise?'trial':'confirmed');assert.equal(room.humanBrief?.mode,'chair');
    assert(room.humanBrief.markdown.includes(chairGoal));assert(!room.humanBrief.markdown.includes(techMarker));assert(room.report.includes(techMarker));
    const raw=await ctx.app.inject({url:api+'/report'});assert.equal(raw.statusCode,200);
    const sha=createHash('sha256').update(raw.rawPayload).digest('hex');assert.equal(room.humanBrief.reportSha256,sha);
    const input={title:'只核对来源，不允许开始',goal:'核对来源',workspaceRoot,sourceMeetingId:id,sourceMeetingRevision:room.revision,sourceMeetingRound:room.focused.number,sourceMeetingUpdatedAt:room.updatedAt,sourceMeetingReportSha256:sha,plannerAgentId:'codex',reviewPlan:true,modelGrants:{implement:[{agentId:'codex',model:'offline-fixture'}],review:[{agentId:'codex',model:'offline-fixture'}]}};
    const deny=async change=>(await ctx.app.inject({method:'POST',url:'/api/runs',payload:{...input,...change}})).statusCode;
    assert.equal(await deny({sourceMeetingReportSha256:'0'.repeat(64)}),409);
    assert.equal(await deny({sourceMeetingTrial:!enterprise}),409);
    const origin=await ctx.app.listen({host:'127.0.0.1',port:0});
    requests.length=0; const initialRuns=Object.keys(ctx.store.snapshot.runs).sort(),initialCalls=modelCalls.length;
    return {origin,id,sha,chairGoal,techMarker,receiptMarker,enterprise,room,calls:modelCalls,initialRuns,initialCalls,requests,runIds:()=>Object.keys(ctx.store.snapshot.runs).sort(),close};
  }catch(e){await close();throw e;}
}
