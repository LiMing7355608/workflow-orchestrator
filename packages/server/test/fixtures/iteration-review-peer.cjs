// Inert protocol peer: responds only to synthetic localhost test data. No tool runs or network calls.
const fs=require('node:fs'),path=require('node:path'),rl=require('node:readline'),args=process.argv.slice(2),[route,flavor,marker]=args;
const send=o=>process.stdout.write(JSON.stringify(o)+'\n'),insist=(x,msg)=>{if(!x)throw Error(msg)};
const provider=route==='codebuddy'?'hy4.1-flash':route==='codex'?'gpt-6.2-sol':'["deepseek-official","deepseek-v4-flash"]';
let response=JSON.stringify({suggestions:[{title:'检查统计约束',priority:'P1',category:'数据',problem:'有待验证',evidence:[{path:'backend/test.py',line:1,quote:'return 4'}],acceptance:'逐个核对样例并检验',rationale:'签收快照中存在所引行'}]});
function checkInput(txt){insist(txt.includes('默认从前端到后端')&&txt.includes('return 4')&&!txt.includes('FORBIDDEN_SYNTHETIC_SECRET'),'review material');const revised=txt.includes('请核验 src/large.ts:424');if(revised)insist(txt.includes('const targetValue = 424;')&&txt.includes('初稿答复'),'targeted context lost');
 const prior=JSON.parse(response);if(revised)prior.suggestions[0].evidence=[{path:'src/large.ts',line:424,quote:'targetValue = 424'}];
 const tag=revised?'按意见':'初稿';response=JSON.stringify({...prior,assistantMessage:tag+'答复：仍须保留原版验收边界。',plan:{title:'签收项目 V2 '+tag,summary:'基于签收版本和本轮明确意见，按前端后端与交付完整规划，保留原有验收边界。',sections:['purpose','baseline','scope','users-roles','frontend','backend','data-interfaces','security-offline','milestones','risks','deliverables-acceptance','changes-invariants'].map(id=>({id,title:id,body:tag+'；先冻结上一版验收，按证据逐项改进，保留可复验记录与回退条件。'}))}});
 fs.appendFileSync(marker,route+'\n');}
function val(a){return args[args.indexOf(a)+1]}
if(route==='codebuddy'){
 if(args.includes('--help')){console.log(['-p, --print','--tools <allowed> Use "" to disable all tools','--strict-mcp-config','--mcp-config <cfg>','--setting-sources <x>','--settings <x>','--permission-mode <mode>','--no-session-persistence','--max-turns <n>','--model <id> Currently supported: (hy4.1-flash, hy-test)','--effort <v> (low, high)','--include-partial-messages'].join('\n'));return}
 insist(args.includes('--tools')&&val('--tools')===''&&val('--permission-mode')==='dontAsk'&&
 JSON.parse(val('--mcp-config')).mcpServers&&JSON.parse(val('--settings')).disableAllHooks&&args.includes('--strict-mcp-config')&&args.includes('--no-session-persistence')&&
 val('--model')===provider&&val('--effort')==='high'&&val('--max-turns')==='1','codebuddy permissions');
 checkInput(fs.readFileSync(0,'utf8'));send({type:'system',subtype:'init',session_id:'qa-1',model:flavor==='wrong'?'another-model':provider});
 if(flavor==='tool')send({type:'assistant',message:{content:[{type:'tool_use',id:'call_qa',name:'Read',input:{}}]}});
 send({type:'assistant',message:{content:[{type:'text',text:response}]}});send({type:'result',result:response,is_error:false});return;
}
if(route==='dsh'&&args.includes('--dump-config')){
 const names={timer:'cordis-plugin-timer',llm:'dsh-llm',session:'dsh-session','session-log-deepseek':'dsh-session-log-deepseek','session-title':'dsh-session-title',agent:'dsh-agent','session-persistence-jsonl':'dsh-session-persistence-jsonl','session-projection':'dsh-session-projection','working-directory':'dsh-working-directory','system-prompt':'dsh-system-prompt',tools:'dsh-tools','agent-loop':'dsh-agent-loop','tool-executor-native':'dsh-tool-executor-native',credentials:'dsh-credentials-local',authorization:'dsh-authorization','deepseek-account':'dsh-deepseek-account-platform','deepseek-llm-api-extensions':'dsh-deepseek-llm-api-extensions','llm-deepseek':'dsh-llm-deepseek-api-key','llm-deepseek-account':'dsh-llm-deepseek-account',acp:'dsh-acp','acp-app-startup':'dsh-acp-app',write:'dsh-tools-fs',shell:'dsh-shell',unknown:'new-tool-provider'};
 let rows=Object.entries(names).map(([id,name])=>({id,name:'@deepseek-ai/'+name}));if(args.includes('--patch'))for(const x of JSON.parse(fs.readFileSync(val('--patch'),'utf8'))){const row=rows.find(y=>y.id===x.id);Object.assign(row,x)}console.log(JSON.stringify(rows));return;
}
if(route==='dsh'){
 const overlay=JSON.parse(fs.readFileSync(val('--patch'),'utf8'));insist(['write','shell','unknown'].every(id=>overlay.some(x=>x.id===id&&x.disabled===true)),'DSH tool exposure');
 insist(process.env.DSH_PERMISSION_MODE==='read-only'&&process.env.DSH_AGENTS_HOME.includes('empty-agents'),'DSH scope');
}
const tid='thread-1',turn='turn-1',sid='session-1';let acpPending,toolResponse;
rl.createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(line),m=r.method,p=r.params;
 const ok=x=>send({...(route==='dsh'?{jsonrpc:'2.0'}:{}),id:r.id,result:x});
 const note=(method,params)=>send({...(route==='dsh'?{jsonrpc:'2.0'}:{}),method,params});
 const done=()=>{note('session/update',{sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:response}}});send({jsonrpc:'2.0',id:acpPending,result:{stopReason:'end_turn'}})};
 if(!m){if(route==='codex'&&r.id===1007){insist(r.result?.success&&JSON.stringify(r.result.contentItems).includes('return 4'),'snapshot not returned');toolResponse?.();return}if(route==='dsh'&&r.id===1001){insist(r.result?.outcome?.outcome==='cancelled'||r.result?.outcome?.optionId==='no','permission not denied');done()}return}
 if(m==='initialized')return;
 if(m==='initialize'){if(route==='codex')insist(p.capabilities.experimentalApi,'experimental');else insist(JSON.stringify(p.clientCapabilities)==='{}','no fs');return ok(route==='dsh'?{protocolVersion:1,agentInfo:{name:'safe-peer',version:'1'},agentCapabilities:{}}:{userAgent:'safe-peer'})}
 if(m==='config/read')return ok({config:{mcp_servers:{local:{},other:{}}}});
 if(m==='model/list')return ok({data:[{model:provider,supportedReasoningEfforts:[{reasoningEffort:'high'}],defaultReasoningEffort:'high'}],nextCursor:null});
 if(m==='thread/start'){
  insist(!p.environments.length&&p.dynamicTools.length===1&&p.dynamicTools[0].name==='signed_archive'&&!p.selectedCapabilityRoots.length&&p.allowProviderModelFallback===false&&p.approvalPolicy==='never'&&p.model===provider&&p.config?.permissions?.[p.permissions]?.filesystem?.[':root']==='none'&&p.config?.mcp_servers.local.enabled===false&&p.config?.mcp_servers.other.enabled===false&&p.config.features.memories===false&&p.config.features.skill_search===false&&p.config.skills.include_instructions===false,'permissions');
  return ok({thread:{id:tid,ephemeral:true},model:provider,approvalPolicy:'never',activePermissionProfile:{id:p.permissions},sandbox:{type:'readOnly',networkAccess:false},runtimeWorkspaceRoots:[],instructionSources:['personal','personal-override','paged','paged-active','paged-stale','paged-duplicate','paged-cursor','personal-linked'].includes(flavor)?[path.join(process.env.CODEX_HOME,flavor==='personal-override'?'AGENTS.override.md':'AGENTS.md')]:flavor==='foreign'?[path.join(p.cwd,'AGENTS.md')]:flavor==='double-guide'?[path.join(process.env.CODEX_HOME,'AGENTS.md'),path.join(process.env.CODEX_HOME,'AGENTS.override.md')]:[]})}
 if(m==='mcpServerStatus/list'){
  const disabled=name=>({name,runtimeStatus:'disabled',pluginId:null,serverInfo:null,serverCapabilities:null,tools:{},resources:[],resourceTemplates:[]});
  if(flavor==='mcp')return ok({data:[{...disabled('extra')}],nextCursor:null});
  if(['personal','personal-override'].includes(flavor))return ok({data:[disabled('local'),disabled('other')],nextCursor:null});
  if(flavor.startsWith('paged')){
    if(!p.cursor)return ok({data:[disabled('local')],nextCursor:'page2'});
    const row=disabled(flavor==='paged-duplicate'?'local':'other');
    if(flavor==='paged-active')row.runtimeStatus='connected';
    if(flavor==='paged-stale')row.tools={hidden:{description:'should not pass'}};
    return ok({data:[row],nextCursor:flavor==='paged-cursor'?'page2':null});
  }
  return ok({data:[],nextCursor:null});
 }
 if(m==='turn/start'){insist(p.model===provider&&!p.environments.length&&p.effort==='high','model not pinned');
  insist(p.outputSchema?.type==='object'&&p.outputSchema.required.join(',')==='assistantMessage,suggestions,plan'&&p.outputSchema.properties.plan.properties.sections.items.properties.id.enum.length===12&&p.outputSchema.additionalProperties===false,'native final JSON schema absent');
  insist(p.input[0].text.includes('本次输出协议：workflow_review_full_v3')&&!p.input[0].text.split('\n{',1)[0].includes('仅输出一个 JSON 对象：{"suggestions"'),'conflicting response instructions');
  checkInput(p.input[0].text);ok({turn:{id:turn,status:'inProgress'}});
  if(flavor==='wrong')note('model/rerouted',{threadId:tid,turnId:turn,model:'another-model'});
  toolResponse=()=>{
   const items=flavor==='split-final'?[
    {id:'commentary',type:'agentMessage',phase:'commentary',text:'进度提示，不是交付：'+JSON.stringify({suggestions:[]})},
    {id:'reply01',type:'agentMessage',phase:'final_answer',text:'最终公开计划如下：'},
    {id:'reply02',type:'agentMessage',phase:'final_answer',text:'\x60\x60\x60json\n'+response+'\n\x60\x60\x60'},
    {id:'reply03',type:'agentMessage',phase:'final_answer',text:'请用户确认本方案。'}
   ]:flavor==='conflict-final'?[
    {id:'reply01',type:'agentMessage',phase:'final_answer',text:response},
    {id:'reply02',type:'agentMessage',phase:'final_answer',text:response.replace('签收项目 V2','冲突计划 V2')}
   ]:flavor==='trunc-final'?[
    {id:'reply01',type:'agentMessage',phase:'final_answer',text:response.slice(0,response.indexOf('"changes-invariants"')+12)}
   ]:[{id:'reply01',type:'agentMessage',phase:'final_answer',text:response}];
   for(const item of items)note('item/completed',{threadId:tid,turnId:turn,item});
   note('turn/completed',{threadId:tid,turn:{id:turn,status:'completed',items,error:null}});
  };if(flavor==='wrong'){toolResponse();return}send({id:1007,method:'item/tool/call',params:{threadId:tid,turnId:turn,tool:'signed_archive',arguments:{action:'read',path:'backend/test.py',from:1}}});return}
 if(m==='session/new'){insist(Array.isArray(p.mcpServers)&&p.mcpServers.length===0,'no MCP');return ok({sessionId:sid,configOptions:[{id:'model',name:'Model',category:'model',type:'select',currentValue:provider,options:[{value:provider,name:'DeepSeek'}]},{id:'reasoning_effort',name:'Effort',category:'thought_level',type:'select',currentValue:'high',options:[{value:'high',name:'High'}]}]})}
 if(m==='session/prompt'){checkInput(p.prompt[0].text);acpPending=r.id;if(flavor==='tool'){send({jsonrpc:'2.0',id:1001,method:'session/request_permission',params:{sessionId:sid,toolCall:{toolCallId:'t1',title:'read',kind:'read'},options:[{optionId:'yes',name:'Allow',kind:'allow_once'},{optionId:'no',name:'Reject',kind:'reject_once'}]}});return}done();return}
 ok({});
});
