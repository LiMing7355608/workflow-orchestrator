import {randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildAgentArgv,createParser,DEFAULT_AGENT_PROFILES,type AgentProfile,type AgentRunRequest,type AgentRunner,type AgentRunResult,type AgentEvent} from '@orchestrator/core';
import {reasoningIdSchema,withReasoning} from './reasoning.js';
import {modelIdSchema,supportsModel} from './text-turn.js';

const maximumOutput = 512_000;
const maximumWire = 8 * 1024 * 1024;
const rec=(x:unknown)=>x&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:undefined;
// Explicit tool-result-only or tool-start events also break the proposal path,
// even where the general-purpose timeline parser marks them as untrusted text.
function hasToolReceipt(value:unknown):boolean{
  if(Array.isArray(value))return value.some(hasToolReceipt);
  const row=rec(value); if(!row)return false;
  const type=row.type;
  if(typeof type==='string'&&['tool_use','tool_result','tool_call','tool_call_update','tool_execution_start','tool_execution_end','orchestrator.tool'].includes(type))return true;
  if(type==='assistant'||type==='user'){
    const blocks=rec(row.message)?.content;
    if(Array.isArray(blocks)&&blocks.some(hasToolReceipt))return true;
  }
  if(typeof type==='string'&&type.startsWith('item.')){
    const kind=rec(row.item)?.type;
    if(typeof kind==='string'&&['command_execution','commandExecution','file_change','fileChange','patch','mcp_tool_call','mcpToolCall','web_search','webSearch'].includes(kind))return true;
  }
  return false;
}
const fail = (error:string, cancelled=false):AgentRunResult => ({ok:false,exitCode:null,output:'',error,...(cancelled&&{cancelled:true})});

// Only known built-in native protocol profiles. User/provider settings cannot supply
// alternate binaries, parser contracts, launch arguments or permission switches here.
function trustedProfile(agent:AgentProfile|undefined):AgentProfile|undefined {
  if(!agent?.enabled || agent.availability==='missing' || agent.id==='opencode' || agent.transport==='http-model') return;
  const base=DEFAULT_AGENT_PROFILES.find(p=>p.id===agent.id);
  if(!base || base.launch.bin!==agent.launch.bin || base.launch.parser!==agent.launch.parser ||
    (base.transport??'cli')!==(agent.transport??'cli')) return;
  return {...base,enabled:true,availability:agent.availability,version:agent.version,defaultModel:agent.defaultModel};
}
export function supportsSupervisorCli(agent:AgentProfile|undefined):boolean { return Boolean(trustedProfile(agent)); }

function acceptedFrame(profile:AgentProfile, text:string):string {
  switch(profile.launch.parser){
    case 'claude-stream-json':return JSON.stringify({type:'assistant',message:{content:[{type:'text',text}]}})+'\n';
    case 'codex-json':return JSON.stringify({type:'item.completed',item:{type:'agent_message',text}})+'\n';
    case 'dsh-json':return JSON.stringify({type:'text',text})+'\n';
    case 'json-result':return JSON.stringify({type:'result',result:text})+'\n';
    default:return text;
  }
}

/** A fresh PM control directory and request, never a worker worktree or a native
 * resumed session. Native adapters retain their user's existing authorization;
 * a temp cwd alone is NOT an OS sandbox. Use conservative profile permissions,
 * disable tools where the native transport supports it, and reject receipts of
 * tool activity from the proposal path. Only the validated public answer may
 * reach the journal/plan parser; no raw tool result, session ID or credential. */
export function createSupervisorCliRunner(runner:AgentRunner, agent:AgentProfile,
  options:{reasoningEffort?:string;allowFixtureOutput?:boolean} = {}):AgentRunner {
  const profile=trustedProfile(agent);
  return {
    async run(request,onChunk){
      if(request.signal?.aborted)return fail('编排器调用已取消。',true);
      if(!profile||request.agentId!==profile.id)return fail('编排器客户端不受支持或不匹配。');
      const prompt=request.prompt??request.stdin;
      if(!prompt?.trim())return fail('编排器没有收到规划或监督任务。');
      const model=request.model??profile.defaultModel;
      if(model!==undefined&&(!modelIdSchema.safeParse(model).success||!supportsModel(profile)))return fail('无法使用指定模型；不会替换成其他模型。');
      const effort=options.reasoningEffort??request.reasoningEffort;
      const negotiatesEffort=['acp','pi-rpc','codex-app-server','claude-sdk'].includes(profile.transport??'cli')||profile.cliModelCatalog==='codebuddy';
      if(effort&&(!reasoningIdSchema.safeParse(effort).success||!negotiatesEffort))return fail('客户端未支持所选思考档位；不会自动换档。');
      let cwd:string|undefined;
      let ownedCwd=false;
      try{
        if(request.cwd?.trim()) {
          cwd=await realpath(request.cwd);
          if(!(await stat(cwd)).isDirectory())throw new Error('workspace is not a directory');
        } else {
          cwd=await mkdtemp(join(await realpath(tmpdir()),'workflow-supervisor-cli-'));
          ownedCwd=true;
        }
        if(request.signal?.aborted)return fail('编排器调用已取消。',true);
        if(request.requireSameSession && (!request.sessionId || !profile.capabilities.resume))return fail('无法确认原 CLI 会话；未另开会话。');
        const argv=buildAgentArgv(profile,{prompt,workdir:cwd,policy:'default',model,
          ...(request.requireSameSession ? {session:request.sessionId,resume:true}: {})});
        // ZCode uses a single --mode selector; its regular default is build, not PM planning.
        if(profile.id==='zcode'){
          const mode=argv.indexOf('--mode');
          if(mode<0||argv[mode+1]!=='build')return fail('Z Code 规划模式配置不匹配。');
          argv[mode+1]='plan';
        }
        // Claude SDK tool list is applied by its host-only supervisorControl path.
        if(profile.transport==='claude-sdk'){
          const at=argv.indexOf('--allowedTools');
          if(at>=0)argv.splice(at,2);
        }
        const parser=createParser(profile.launch.parser,true);
                let answer='',final='',wire=0,overflow=false,usedTool=false,hadError=false,audit='';
        const inspect=(line:string)=>{if(!line.trim())return;try{if(hasToolReceipt(JSON.parse(line)))usedTool=true;}catch{/* no native JSON receipt */}};
        const auditChunk=(chunk:string)=>{
          if(profile.launch.parser==='plain')return;
          audit+=chunk;
          if(profile.launch.parser==='json-result')return;
          const lines=audit.split('\n');audit=lines.pop()??'';
          for(const line of lines)inspect(line);
        };
        const collect=(events:AgentEvent[])=>{
          if(request.signal?.aborted)return;
          for(const event of events){
            if(event.kind==='session'&&event.sessionId) request.onNativeSession?.(event.sessionId);
            if(event.kind==='tool')usedTool=true;
            if(event.kind==='error')hadError=true;
            // TraeSimpleConsole has already selected the official final-result panel,
            // while ZCodeDocument exposes only its final result. These clients do not
            // prove that no internal tool ran; never represent them as OS-sandboxed.
            if(event.kind==='text'&&(event.publicText||profile.launch.parser==='plain')){
              answer+=(event.text??'');
              if(answer.length>maximumOutput){overflow=true;answer='';}
            }else if(event.kind==='result'&&event.text){
              final=event.text;
              if(final.length>maximumOutput){overflow=true;final='';}
            }
          }
        };
        request.onCallStart?.(randomUUID());
        const scoped:AgentRunRequest = withReasoning(profile,{
          runId:request.runId,nodeId:request.nodeId,agentId:profile.id,bin:profile.launch.bin,argv,cwd,prompt,
          stdin:profile.launch.stdin?prompt:undefined,model,exactModel:Boolean(model),policy:'default',supervisorControl:true,
          timeoutMs:request.timeoutMs,signal:request.signal,observeTurnActivity:request.observeTurnActivity,
          ...(request.onNativeSession&&{onNativeSession:request.onNativeSession}),
          ...(request.requireSameSession&&{sessionId:request.sessionId,requireSameSession:true}),
          requireDeliverables:request.requireDeliverables,onProcessStatus:request.onProcessStatus,onUsage:request.onUsage,
        },effort);
        const result=await runner.run(scoped,chunk=>{
          if(request.signal?.aborted||overflow)return;
          wire+=Buffer.byteLength(chunk);
          if(wire>maximumWire){overflow=true;return;}
          auditChunk(chunk); collect(parser.push(chunk));
        });
        if(!overflow){inspect(audit);collect(parser.finish());}
        if(request.signal?.aborted||result.cancelled)return fail('编排器调用已取消。',true);
        if(usedTool)return fail('编排器报告了工具调用，已丢弃本轮建议；不会把工具结果作为调度指令。');
        if(overflow)return fail('编排器回复超出长度限制。');
        if(!result.ok||hadError)return {...fail('编排器客户端未完成本轮调用。'),exitCode:result.exitCode,timedOut:result.timedOut};
        let accepted=(final||answer).trim();
        // Mock transports in the host test harness may not emit native frames.
        // This is never selected by a real transport or a user input flag.
        if(!accepted&&options.allowFixtureOutput&&result.output.length<=maximumOutput){
          const fixture=result.output.trim();
          const fence=/^```(?:json)?\s*([\s\S]*?)```$/.exec(fixture);
          try { JSON.parse(fence?.[1]??fixture);accepted=fixture; } catch { /* not a fixture reply */ }
        }
        if(!accepted)return fail('编排器未返回可确认的公开正文。');
        onChunk(acceptedFrame(profile,accepted));
        return {ok:true,exitCode:result.exitCode,output:accepted};
      }catch{return fail(request.signal?.aborted?'编排器调用已取消。':'编排器客户端未完成本轮调用。',Boolean(request.signal?.aborted));}
      finally{if(cwd&&ownedCwd)await rm(cwd,{recursive:true,force:true,maxRetries:3}).catch(()=>{});}
    },
  };
}
