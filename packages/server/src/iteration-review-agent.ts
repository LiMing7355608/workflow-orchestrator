import {prepareIterationReviewPrompt} from './iteration-review-reply.js';
import {safeCodexReviewPreflightMessage} from './runners/codex.js';
import {mkdtemp,mkdir,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createParser,findAgent,grantedModel,type AgentProfile,type AgentRunner,type AgentRunRequest,type AgentRunResult,type AgentUsageReport,type RunFacts,type TokenUsage} from '@orchestrator/core';
import {iterationReviewHash,type IterationReviewer,type IterationReviewChoice,type IterationReviewAgent,type IterationReviewerResult} from './iteration-review.js';
import {restrictedOpenCode,restrictedOpenCodeEnvironment} from './opencode-pm.js';
import {listCliModels} from './cli-models.js';
import {HttpModelRunner,externalModelId,type ModelProviders} from './model-providers.js';
import {pinnedSupervisorProviders,supervisorService} from './supervisor-provider-pin.js';
import {reasoningIdSchema,withReasoning} from './reasoning.js';
import type {ModelPool} from './model-pool.js';

import {prepareTextReview,isTextReview,textReviewTransport,textReviewSelectionError,reviewBlockReason,type ReviewIdentityJob} from './iteration-cli-catalog.js';
import {isReviewModel,isNativeReview,nativeReviewTransport,prepareNativeReview} from './iteration-native.js';
const safeModel=/^[A-Za-z0-9][A-Za-z0-9_.:/@+~#-]{0,255}$/;
import { isOpenCodeModelId } from './opencode-model-id.js';
type Providers=Pick<ModelProviders,'get'|'resolveProvider'>;

function safeTransport(agent:AgentProfile,providers:Providers):{transport:IterationReviewer['transport']}|{reason:string}{
  if(agent.availability==='missing')return {reason:'未检测到本机客户端，请先安装并在 Agent 工作台重新探测。'};
  if(!agent.enabled)return {reason:'此客户端尚未启用，请先在 Agent 工作台启用。'};
  if(restrictedOpenCode(agent)&&agent.cliModelCatalog==='opencode')return {transport:'opencode'};
  if(agent.id==='pi'&&agent.transport==='pi-rpc'&&agent.launch.bin==='pi'&&agent.launch.parser==='dsh-json')return {transport:'pi-rpc'};
  if(agent.transport==='http-model')return supervisorService(agent.id,providers.get(agent.id))?{transport:'http-model'}:{reason:'此模型接口未配置可核对的服务地址。'};
  const native=nativeReviewTransport(agent);if(native)return {transport:native};
  const text=textReviewTransport(agent);return text?{transport:text}:{reason:reviewBlockReason(agent.id)};
}
export function availableIterationReviewAgents(catalog:AgentProfile[],providers:Providers):IterationReviewAgent[]{
  return catalog.map(agent=>({agentId:agent.id,label:agent.label,...safeTransport(agent,providers)}));
}
function sameProducerModel(run:RunFacts,agentId:string,model:string){
  if(run.plannerAgentId===agentId&&run.roleModels?.plan===model||run.implementAgentId===agentId&&run.roleModels?.implement===model)return true;
  if(run.modelGrants?.implement.some(grant=>grant.agentId===agentId&&grant.model===model))return true;
  return Object.values(run.nodes).some(n=>n.type==='implement'&&(()=>{const grant=grantedModel(run.modelGrants,n);return grant?.agentId===agentId&&grant.model===model;})());
}
/** The user explicitly chooses a separate desk-review session from the current
 * configured catalogue, not the previous implement/review role. Same-model
 * selection is allowed with a bias warning; independence is session/scope. */
export function resolveIterationReviewer(run:RunFacts,catalog:AgentProfile[],providers:Providers,choice:IterationReviewChoice):IterationReviewerResult{
  const agent=findAgent(choice.agentId,catalog);
  if(!agent)return {reason:'找不到所选审查客户端；请重新载入 Agent 目录。'};
  const capability=safeTransport(agent,providers);if('reason' in capability)return capability;
  const {transport}=capability;
  if(!(transport==='dsh-review'?isReviewModel(choice.model)&&choice.model.startsWith('['):safeModel.test(choice.model))||choice.reasoningEffort&&!reasoningIdSchema.safeParse(choice.reasoningEffort).success)
    return {reason:'模型或思考档位不合法，未发送任何请求。'};
  if(isTextReview(transport)){const reason=textReviewSelectionError(transport,choice.model,choice.reasoningEffort);if(reason)return {reason};}
  if(transport==='opencode'&&!isOpenCodeModelId(choice.model))return {reason:'请选择 OpenCode 原生目录的精确 provider/model ID，不能带有替代档位。'};
  if(transport==='pi-rpc'&&!choice.model.includes('/'))return {reason:'请选择 Pi 原生目录的精确 provider/model ID。'};
  if(transport==='http-model'&&!externalModelId.safeParse(choice.model).success)return {reason:'模型接口的精确模型标识不可用。'};
  const service=transport==='http-model'?providers.get(agent.id):undefined;
  if(transport==='http-model'&&(!service||!supervisorService(agent.id,service)))return {reason:'当前接口服务地址无法核对。'};
  if(service&&choice.reasoningEffort&&!service.reasoning?.levels.includes(choice.reasoningEffort))
    return {reason:'当前所选接口尚未配置该思考档位，不会自动替换。'};
  const id=iterationReviewHash([agent.id,choice.model,choice.reasoningEffort??null,transport]);
  const pin=iterationReviewHash([id,agent.version??null,agent.launch.bin,agent.launch.parser,agent.transport??'cli',
    service?supervisorService(agent.id,service):null,service?.reasoning??null]);
  const warning=sameProducerModel(run,agent.id,choice.model)?'当前选择与上一轮编排器或实现模型相同；本轮仍使用全新的独立只读会话，但可能有类似偏差。':undefined;
  return {reviewer:{id,agentId:agent.id,model:choice.model,reasoningEffort:choice.reasoningEffort,label:agent.label,
    transport,pin,timeoutMs:Math.max(30_000,Math.min(300_000,Math.trunc(agent.timeoutMs)||300_000)),...(warning?{warning}:{})}};
}

/** The signed run's actual review grant, never current preference defaults.
 * A distinct model/client from implementation and PM is needed for the
 * independent second opinion; no model/service/effort is substituted. */
export function iterationReviewers(run:RunFacts,catalog:AgentProfile[],providers:Providers){
  const grants=run.modelGrants?.review??(run.reviewAgentId&&run.roleModels?.review?[{
    agentId:run.reviewAgentId,model:run.roleModels.review,reasoning:run.roleReasoning?.review
  }]:[]);
  const producerKeys=new Set<string>();
  const key=(agentId:string|undefined,model:string|undefined)=>JSON.stringify([agentId,model]);
  if(run.plannerAgentId&&run.roleModels?.plan)producerKeys.add(key(run.plannerAgentId,run.roleModels.plan));
  for(const producer of run.modelGrants?.implement??[])producerKeys.add(key(producer.agentId,producer.model));
  if(run.implementAgentId&&run.roleModels?.implement)producerKeys.add(key(run.implementAgentId,run.roleModels.implement));
  for(const node of Object.values(run.nodes)){
    if(node.type!=='implement')continue;
    const grant=grantedModel(run.modelGrants,node);
    if(grant)producerKeys.add(key(grant.agentId,grant.model));
    else if(node.agentId===run.implementAgentId&&run.roleModels?.implement)producerKeys.add(key(node.agentId,run.roleModels.implement));
  }
  const reviewers:IterationReviewer[]=[],unavailableReviewers:{agentId:string;model?:string;reason:string}[]=[];
  const seen=new Set<string>();
  for(const grant of grants){
    const agent=findAgent(grant.agentId,catalog),deny=(reason:string)=>unavailableReviewers.push({agentId:grant.agentId,model:grant.model,reason});
    if(seen.has(JSON.stringify(grant)))continue;seen.add(JSON.stringify(grant));
    if(!agent?.enabled||agent.availability==='missing'){deny('该已授权审查客户端未启用或未安装。');continue;}
    if(!isReviewModel(grant.model)||grant.reasoning&&!reasoningIdSchema.safeParse(grant.reasoning).success){deny('模型 ID 或思考档位不能精确核实。');continue;}
    if(producerKeys.has(key(grant.agentId,grant.model))){deny('此模型已用于该版实现或总控，不能冒充独立复核；请选其他已授权审查模型。');continue;}
    const openCode=restrictedOpenCode(agent)&&agent.cliModelCatalog==='opencode'&&isOpenCodeModelId(grant.model);
    const service=agent.transport==='http-model'?pinnedSupervisorProviders(run,providers).get(agent.id):undefined;
    const native=nativeReviewTransport(agent);
    if(native||textReviewTransport(agent)||agent.id==='pi'&&agent.transport==='pi-rpc'){
      const pinned=resolveIterationReviewer(run,catalog,providers,{agentId:agent.id,model:grant.model,reasoningEffort:grant.reasoning});
      if('reviewer' in pinned)reviewers.push(pinned.reviewer);else deny(pinned.reason);
      continue;
    }
    if(!openCode&&!service){deny(agent.transport==='http-model'?'上一版没有绑定此审查服务或服务已变更。':reviewBlockReason(agent.id));continue;}
    if(service&&grant.reasoning&&!service.reasoning?.levels.includes(grant.reasoning)){deny('当前已绑定服务不支持原授权思考档位。');continue;}
    const transport=openCode?'opencode' as const:'http-model' as const;
    const id=iterationReviewHash([grant.agentId,grant.model,grant.reasoning??null,transport]);
    const pin=iterationReviewHash([id,agent.version??null,agent.launch.bin,agent.launch.parser,agent.transport??'cli',
      service?supervisorService(agent.id,service):null,service?.reasoning??null]);
    reviewers.push({id,agentId:grant.agentId,model:grant.model,...(grant.reasoning?{reasoningEffort:grant.reasoning}:{}),
      label:agent.label,transport,pin,timeoutMs:Math.max(30_000,Math.min(300_000,Math.trunc(agent.timeoutMs)||300_000))});
  }
  if(!grants.length)unavailableReviewers.push({agentId:run.reviewAgentId??'review',reason:'上一版未冻结可核对的独立审查模型授权。'});
  return {reviewers,unavailableReviewers,defaultReviewerId:reviewers[0]?.id};
}

function sanitizedFailure(result:AgentRunResult){
  if(result.timedOut||result.diagnostic?.kind==='timeout')return '单次独立审查已超时，未自动重试。';
  const reason=result.error??'';
  const safeCodex=safeCodexReviewPreflightMessage(reason);if(safeCodex)return safeCodex;
  if(result.diagnostic?.status===429||/\b429\b|rate.limit|quota|额度|限流|余额不足/i.test(reason))return '选定客户端额度或调用频率受限；本轮未重试、未切换模型。';
  if([401,403].includes(result.diagnostic?.status??0)||/\b40[13]\b|auth|login|登录|认证/i.test(reason))return '选定客户端未授权或登录失效；请核对后明确重试。';
  if(/模型切换|rerout/i.test(reason))return '所选客户端报告模型发生切换，未采用结果；请确认原模型可用。';
  if(/HTTP.*(?:50[0-4]|52[0-4])|request timed out|network error|socket|网络|连接超时|连接中断|stream disconnected|ECONNRESET|ETIMEDOUT/i.test(reason))return '选定客户端服务或网络连接中断；请核对网络后明确重试，不会切换模型。';
  if(/工具调用|tool/i.test(reason))return '选定客户端报告了工具调用，已拒绝其审查结果。';
  return '选定模型未完成本轮明确调用，请检查客户端、网络或回复格式；不会自动切换模型。';
}
const tokenNames=['input','output','cacheRead','cacheWrite','reasoning','total'] as const;
function usageCollector(){
  const reports=new Map<string,TokenUsage>(),models=new Set<string>();
  return {
    observeModel(id:string){if(isReviewModel(id))models.add(id);},
    observe(report:AgentUsageReport){
      if(report.model&&isReviewModel(report.model))models.add(report.model);
      if(!reports.has(report.key)&&reports.size>=64)return;
      const bounded:TokenUsage={};
      for(const name of tokenNames){const n=report.tokens?.[name];if(typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=1e10)bounded[name]=n;}
      if(Object.keys(bounded).length)reports.set(report.key,bounded);
    },
    receipt(){
      const usage:TokenUsage={};
      for(const row of reports.values())for(const name of tokenNames){const n=row[name];if(n!==undefined)usage[name]=(usage[name]??0)+n;}
      return {usage:Object.keys(usage).length?usage:undefined,reportedModel:models.size===1?[...models][0]:undefined,modelConflict:models.size>1};
    },
  };
}

import { publicReviewNote,type ObserveReview } from './iteration-review-monitor.js';
interface InvokeOptions {
  observe?:ObserveReview;
  reviewSnapshotRead?:AgentRunRequest['reviewSnapshotRead'];
  mode:'real'|'mock';pool:ModelPool;openCode?:AgentRunner;providers:Providers;
  /** Resolve the exact currently chosen client/model/effort/service again. */
  current():{run:RunFacts;catalog:AgentProfile[]}|undefined;
}
/** One explicit request, one pool admission, no worker or resumed conversation.
 * No old run events/token records are changed. A fresh empty cwd is not an OS
 * sandbox: each native route must enforce tool denial and explicit model selection.
 * The model receives only a host-read projection. HTTP declares no tools. */
export async function invokeIterationReviewer(reviewer:IterationReviewer,prompt:string,receiptId:string,signal:AbortSignal,options:InvokeOptions){
  const failed=(error:string)=>({ok:false,error});
  if(signal.aborted)return failed('独立审查未启动。');
  let cwd:string|undefined,closeRuntime:(()=>void)|undefined;
  const usage=usageCollector();const observe:ObserveReview=e=>{if(!signal.aborted)options.observe?.(e)};
  try{
    cwd=await mkdtemp(join(await realpath(tmpdir()),'workflow-iteration-review-'));
    const config=join(cwd,'config');await mkdir(config);
    const empty=join(cwd,'empty');await mkdir(empty);
    const outputPrompt=prepareIterationReviewPrompt(prompt);
    const job:ReviewIdentityJob={runId:'iteration-review-'+receiptId,nodeId:'independent-optimization',agentId:reviewer.agentId,model:reviewer.model,
      exactModel:true,reasoningEffort:reviewer.reasoningEffort,prompt:outputPrompt,stdin:outputPrompt,
      ...(reviewer.transport==='codex-review'&&options.reviewSnapshotRead?{reviewSnapshotRead:(q:unknown)=>{
        if(signal.aborted)return {ok:false,text:'审查已停止。'};
        const result=options.reviewSnapshotRead!(q),action=(q as {action?:unknown}|null)?.action;
        if(result.ok&&(action==='read'||action==='search'||action==='list'))observe({kind:action});
        return result;
      }}:{}),bin:reviewer.transport==='opencode'?'opencode':reviewer.transport==='pi-rpc'?'pi':'',
      argv:[],cwd:empty,policy:'default',timeoutMs:reviewer.timeoutMs,signal,supervisorControl:true,
      observeTurnActivity:true,onProcessStatus:phase=>{if(phase==='cli_started')observe({kind:'client_started'});
        else if(phase==='cli_working'||phase==='cli_active'||phase==='cli_waiting_result')observe({kind:'client_activity'});},
      onUsage:report=>usage.observe(report),reviewReportIdentity:id=>usage.observeModel(id)};
    return await options.pool.withSlot(job,async raw=>{
      // Recheck configuration after waiting for a slot, before any third-party transfer.
      function resolve(){
        const c=options.current();if(!c)return;
        const resolved=resolveIterationReviewer(c.run,c.catalog,options.providers,reviewer);
        const selected='reviewer' in resolved&&resolved.reviewer.id===reviewer.id&&resolved.reviewer.pin===reviewer.pin;
        const agent=findAgent(reviewer.agentId,c.catalog);
        return selected&&agent?{c,agent}:undefined;
      }
      const admitted=resolve();
      if(!admitted||signal.aborted)return {ok:false,output:'',exitCode:null,error:'排队期间来源或审查模型配置变化，未发送调用。'};
      observe({kind:'checking'});
      let scoped:AgentRunner;let selectedJob:ReviewIdentityJob=job;
      if(reviewer.transport==='opencode'){
        if(options.mode==='real'){
          // Catalog discovery has no project contents or tools. The same fresh
          // denial config is used for discovery; exact enabled model + effort
          // must be confirmed locally before starting the standalone review.
          let listing;
          try{listing=await listCliModels(admitted.agent,empty,reviewer.model,restrictedOpenCodeEnvironment(config,true));}
          catch{return {ok:false,output:'',exitCode:null,error:'原审查模型目录无法验证，未发送调用。'};}
          const exact=listing.models.find(m=>m.id===reviewer.model);
          if(!exact||reviewer.reasoningEffort&&!exact.reasoning?.levels.some(level=>level.id===reviewer.reasoningEffort)||!resolve()||signal.aborted)
            return {ok:false,output:'',exitCode:null,error:'精确审查模型或原思考档位未由当前客户端确认，未发送调用。'};
          if(!options.openCode)return {ok:false,output:'',exitCode:null,error:'无可用的无工具 OpenCode 审查适配器。'};
          scoped=options.openCode;
        }else scoped=raw;
      }else if(isTextReview(reviewer.transport)){
        if(options.mode==='real'){
          try{selectedJob=await prepareTextReview(reviewer.transport,job,config,signal);closeRuntime=selectedJob.reviewCleanup;}
          catch(e){const m=(e as Error).message;return {ok:false,exitCode:null,output:'',error:/^(?:精确审查模型|当前 Gemini CLI |当前 Qoder |当前 Qwen Code )/.test(m)?m:'当前所选 CLI 无法安全启动；未发送项目材料。'};}
          if(!resolve()||signal.aborted)return {ok:false,exitCode:null,output:'',error:'排队期间来源或审查模型配置变化，未发送调用。'};
        }
        scoped=raw;
      }else if(isNativeReview(reviewer.transport)){
        if(options.mode==='real'){
          try{selectedJob=await prepareNativeReview(reviewer.transport,job,config,signal);}
          catch(error){const reason=(error as Error).message;
            return {ok:false,exitCode:null,output:'',error:/^(?:当前|精确审查模型|无法核实 DSH|所选 DSH)/.test(reason)?reason:'当前所选 CLI 的只读审查能力未能核实，未发送项目材料。'};}
          if(!resolve()||signal.aborted)return {ok:false,output:'',exitCode:null,error:'排队期间来源或审查模型配置变化，未发送调用。'};
        }
        scoped=raw;
      }else if(reviewer.transport==='pi-rpc'){
        // Pi's supervisorControl is a native --no-tools/no-session route. The
        // RPC peer confirms selected model/effort before sending its first prompt.
        scoped=raw;
      }else{
        const currentService=options.providers.get(reviewer.agentId),servicePin=supervisorService(reviewer.agentId,currentService);
        if(!servicePin||!resolve()||signal.aborted)return {ok:false,output:'',exitCode:null,error:'所选审查模型接口已改变。'};
        const get=(id:string)=>{const row=options.providers.get(id);return id===reviewer.agentId&&supervisorService(id,row)===servicePin&&resolve()?row:undefined;};
        scoped=options.mode==='mock'?raw:new HttpModelRunner({get,resolveProvider:async id=>{
          if(!get(id))return;
          const service=await options.providers.resolveProvider(id);
          // Do not let a queued request outlive the selected endpoint or tier.
          return service&&supervisorService(id,service)===servicePin&&get(id)?{...service,maxOutputTokens:Math.min(service.maxOutputTokens??8192,8192)}:undefined;
        }});
      }
      const textTransport=isTextReview(reviewer.transport);const inspectNative=(isNativeReview(reviewer.transport)||textTransport)&&options.mode==='real';
      const parser=createParser(inspectNative?admitted.agent.launch.parser:'opencode-json',true);
      let answer='',finalAnswer='',unsafe=false,overflow=false,hadError=false;
      let publicChars=0,publicPrefix='',noted=false;
      const showPublic=(s:string)=>{
        if(!s||signal.aborted)return;
        publicChars=Math.min(280000,publicChars+s.length);
        observe({kind:'public_output',chars:publicChars});
        if(!noted&&publicPrefix.length<12000){
          publicPrefix+=s.slice(0,12000-publicPrefix.length);
          const note=/[},]/.test(s)?publicReviewNote(publicPrefix):undefined;
          if(note){observe({kind:'public_note',note});noted=true;}
        }
      };
      const feed=(events:ReturnType<typeof parser.push>)=>{
        for(const event of events){
          if(event.kind==='tool')unsafe=true;
          if(event.kind==='error')hadError=true;
          if(event.kind==='result'&&event.text&&inspectNative){if(event.text.length>96_000)overflow=true;else finalAnswer=event.text;}
          if(event.kind==='text'&&event.publicText&&event.text){
            if(answer.length+event.text.length>96_000)overflow=true;
            else {answer+=event.text;showPublic(event.text);}
          }
        }
      };
      observe({kind:'dispatched'});
      // Pi emits normalized assistant text envelopes. HTTP's runner callback
      // only receives assistant content, not wire frames or reasoning.
      const piParser=reviewer.transport==='pi-rpc'?createParser('dsh-json',true):undefined;
      const piFeed=(events:ReturnType<typeof parser.push>)=>{for(const e of events)if(e.kind==='text'&&e.publicText&&e.text)showPublic(e.text);};
      const result=await scoped.run(withReasoning(admitted.agent,selectedJob,reviewer.reasoningEffort),chunk=>{
        if(signal.aborted||overflow)return;
        if(reviewer.transport==='opencode'||inspectNative)feed(parser.push(chunk));
        else if(piParser&&options.mode==='real')piFeed(piParser.push(chunk));
        else if(reviewer.transport==='http-model'&&options.mode==='real')showPublic(chunk);
      });
      if(piParser&&options.mode==='real')piFeed(piParser.finish());
      observe({kind:'returned'});
      if(result.ok&&selectedJob.reviewProof&&!selectedJob.reviewProof())return {ok:false,output:'',exitCode:null,error:'当前 Gemini CLI 未核验本轮原服务、精确模型与签收材料的回复，未采用本轮结果。'};
      if(reviewer.transport==='opencode'||inspectNative)feed(parser.finish());
      if(inspectNative&&!textTransport&&reviewer.transport!=='codebuddy-review'&&Buffer.byteLength(result.output)>96_000)overflow=true;
      if(unsafe||overflow||hadError&&result.ok)return {ok:false,output:'',exitCode:null,error:'独立审查报告了工具调用、错误或超长回复，未采用。'};
      if(reviewer.transport==='opencode'&&options.mode==='real')return {...result,output:answer};
      if(inspectNative&&(textTransport||reviewer.transport==='codebuddy-review'))return {...result,output:finalAnswer||answer};
      return result;
    }).then(result=>{
      const {modelConflict,...receipt}=usage.receipt();
      if(modelConflict)return {...failed('客户端报告多个不同模型，未采用本轮建议。'),...receipt};
      if(result.ok&&!signal.aborted&&isTextReview(reviewer.transport)&&options.mode==='real'&&receipt.reportedModel!==reviewer.model)
        return {...failed('客户端未回报与选择一致的精确模型，本轮未采用。'),...receipt};
      if(!result.ok||signal.aborted){
        const known=/^(?:排队期间来源|原审查模型目录|精确审查模型|无可用的无工具|所选审查模型接口|当前所选 CLI|当前 Gemini CLI |当前 Qoder |当前 Qwen Code |当前 CodeBuddy|当前 DSH|无法核实 DSH|所选 DSH)/.test(result.error??'');
        return {...failed(known?result.error!:sanitizedFailure(result)),...receipt};
      }
      return {ok:true,output:result.output,...receipt};
    });
  }catch{return {...failed('独立审查未能启动选定客户端，未自动重试或切换模型。'),...usage.receipt()};}
  finally{closeRuntime?.();if(cwd)await rm(cwd,{recursive:true,force:true,maxRetries:3}).catch(()=>{});}
}
