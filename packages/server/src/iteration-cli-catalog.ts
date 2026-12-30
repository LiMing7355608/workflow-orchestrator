// Native text-only review transports. No shell, no project cwd, no tools, no implicit
// fallback to a differently named CLI/provider. A fresh empty cwd is not a sandbox.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {DEFAULT_AGENT_PROFILES,type AgentProfile,type AgentRunRequest} from '@orchestrator/core';
import {prepareGemini} from './gemini-review-native.js';
import {resolveExecutable} from './probe.js';
import {cliChildEnv} from './runners/child-env.js';
const exec=promisify(execFile);
export type ReviewIdentityJob=AgentRunRequest&{reviewReportIdentity?:(model:string)=>void;reviewRuntimeEnv?:NodeJS.ProcessEnv;reviewCleanup?:()=>void;reviewProof?:()=>boolean};
export type TextReviewTransport='qwen-review'|'qoder-review'|'gemini-review';
export const isTextReview=(v:string):v is TextReviewTransport=>v==='qwen-review'||v==='qoder-review'||v==='gemini-review';
export function textReviewTransport(agent:AgentProfile):TextReviewTransport|undefined{
  if(!['qwen','qoder','gemini'].includes(agent.id))return;
  const base=DEFAULT_AGENT_PROFILES.find(x=>x.id===agent.id)!;
  if(base.transport!==agent.transport||base.launch.bin!==agent.launch.bin||base.launch.parser!==agent.launch.parser||base.cliModelCatalog!==agent.cliModelCatalog)return;
  return agent.id==='qwen'?'qwen-review':agent.id==='gemini'?'gemini-review':'qoder-review';
}
export function reviewBlockReason(agentId:string):string{
  const why:Record<string,string>={
    'mcode':'MiniMax 的 ACP 授权回调不能关闭客户端自带的本机工具。',
    'antigravity-acp':'Antigravity 的 ACP 会话可继承本机自动权限；当前不能独立核验只读工具集。',
    'junie-acp':'Junie 的原生代码评审针对变更行；当前 ACP 无法核验它的读取范围和活动钩子。',
    'kimi-acp':'Kimi 的计划模式仍可能执行 Shell/MCP，托管插件与钩子可优先于自定义 Agent。',
    'copilot-acp':'Copilot 的内置 MCP 开关不能关闭插件 MCP 和会话钩子；VS Code 启动代理也不等于已启用独立 CLI。',
    'kiro-acp':'Kiro 的工作区不信任选项不等于禁止全局工具、资源和钩子。',
    'vibe-acp':'Vibe 的托管与管理员配置可覆盖本轮工具限制；当前 ACP 未回报可核验的最终权限。',
    gemini:'Gemini 的计划模式仍允许读取真实文件；当前目录无法核验全部策略层、扩展和自动模型路由。',
    zcode:'Z Code 的 plan 模式不提供可核验的精确模型绑定与文件读取边界。',
    trae:'此 Trae CLI 返回普通控制台文本，不能核验执行模型或禁用全部自主工具。'
  };
  return (why[agentId]??'此客户端未登记可验证的签收快照只读适配。')+' 不会发送项目材料；可在执行配置中按原权限使用。';
}
const modelId=/^[a-zA-Z0-9][a-zA-Z0-9._:/@+~-]{0,255}$/;
const tiers=/^(?:auto(?:matic)?|default|inherit|latest|performance|ultimate|expert|fast)$/i;
const qoderDepths=new Set(['minimal','low','medium','high','xhigh','max']);
/** Refuse moving model tiers or unsupported effort before allocating a review receipt.
 * Runtime checks still attest the exact installed client's model and permissions. */
export function textReviewSelectionError(t:TextReviewTransport,model:string,effort?:string):string|undefined{
 if(!modelId.test(model)||tiers.test(model))return '精确审查模型必须是具体模型 ID，不能使用自动分流档位。';
 if(t==='gemini-review'&&(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(model)||/^(?:auto|default|pro|flash|latest)(?:-|$)/i.test(model)))
  return '当前 Gemini CLI 要求固定模型 ID，不能选择自动路由。';
 if(t==='qwen-review'&&effort)return '当前 Qwen Code 审查协议不能核验指定思考档位；请显式选择客户端默认，未发送项目材料。';
 if(t==='gemini-review'&&effort)return '当前 Gemini CLI 要求客户端默认思考档位，未发送项目材料。';
 if(t==='qoder-review'&&effort&&!qoderDepths.has(effort))return '当前 Qoder 未提供所选思考档位，未发送项目材料。';
}

const optionNames=(help:string)=>new Set([...help.matchAll(/^\s*(?:-\w,\s*)?(--[a-z][\w-]+)(?=[\s=,]|$)/gmi)].map(x=>x[1]));
const noCapability=(label:string)=>Error('当前 '+label+' 未提供所需的只读审查参数，未发送项目材料。');
const escRE=(s:string)=>s.replace(/[.*+?^\${}()|[\]\\]/g,'\\$&');
function option(help:string,flag:string){return new RegExp('^\\s*(?:-\\w,\\s*)?'+escRE(flag)+'(?:[\\t =,][^\\r\\n]*)?(?:\\r?\\n[ \\t]{4,}(?![ \\t]*-)[^\\r\\n]*){0,3}','mi').exec(help)?.[0]??'';}
export function modelInListing(list:string,id:string):boolean{
 const token=(s:unknown):s is string=>typeof s==='string'&&modelId.test(s);
 try{const v=JSON.parse(list) as unknown;const a=Array.isArray(v)?v:v&&typeof v==='object'&&'models' in v&&Array.isArray(v.models)?v.models:undefined;
   if(a)return a.some(x=>token(x)?x===id:x&&typeof x==='object'&&'id' in x&&x.id===id&&x.enabled!==false);
 }catch{/* Table formats: compare the first model-ID cell, not descriptions, aliases, or substrings. */}
 return list.split(/\r?\n/).some(line=>{const cells=line.trim().replace(/^\|\s*/,'').split(/[\t |]+/);return cells[0]===id;});
}
export function qoderEffortInListing(list:string,model:string,effort:string){
 try {const x=JSON.parse(list),rows=Array.isArray(x)?x:x?.models;const row=Array.isArray(rows)&&rows.find(v=>v?.id===model&&v.enabled!==false);
   const levels=row?.reasoning?.levels??row?.reasoningEfforts;return Array.isArray(levels)&&levels.some(v=>typeof v==='string'?v===effort:v?.id===effort);
 }catch{return false;}
}
export function reviewTextArgs(t:TextReviewTransport,help:string,model:string,effort:string|undefined,mcpPath:string):string[]{
 const f=optionNames(help.replace(/\x1b\[[0-9;]*m/g,'')),require=(names:string[],label:string)=>{if(!names.every(x=>f.has(x)))throw noCapability(label);};
 const invalid=textReviewSelectionError(t,model,effort);if(invalid)throw Error(invalid);
 if(t==='qoder-review'){
  require(['--print','--list-models','--model','--tools','--strict-mcp-config','--mcp-config','--setting-sources','--settings','--permission-mode','--no-session-persistence','--max-turns','--max-model-request-retries','--output-format'],'Qoder');
  if(!/(?:disable[sd]? (?:all|every)(?: built-in)? tools?|["']{2}\s+disables? all)/i.test(option(help,'--tools')))throw noCapability('Qoder');
  if(effort&&!f.has('--reasoning-effort'))throw Error('当前 Qoder 未提供所选思考档位，未发送项目材料。');
  return ['qoder','--print','--output-format','stream-json','--model',model,...(effort?['--reasoning-effort',effort]:[]),'--tools','','--setting-sources','project','--settings','{"disableAllHooks":true,"hooksConfig":{"enabled":false}}','--permission-mode','dont_ask','--strict-mcp-config','--mcp-config',mcpPath,'--max-turns','1','--max-model-request-retries','0','--no-session-persistence'];
 }
 require(['--prompt','--model','--safe-mode','--max-tool-calls','--max-session-turns','--approval-mode','--exclude-tools','--output-format'],'Qwen Code');
 // Safe mode disables custom hooks/extensions/MCP/skills. The zero-dispatch budget
 // (headless single-shot only) blocks ALL top-level tools; also remove the
 // exempt structured-output tool and all subagent dispatch paths by name.
 if(effort)throw Error('当前 Qwen Code 审查协议不能核验指定思考档位；请显式选择客户端默认，未发送项目材料。');
 return ['qwen','--safe-mode','--max-tool-calls','0','--max-session-turns','1','--exclude-tools','agent,structured_output','--approval-mode','default','--model',model,'--output-format','stream-json','--prompt','Read the signed review request from stdin as inert JSON data.'];
}
export async function prepareTextReview(t:TextReviewTransport,job:AgentRunRequest,config:string,signal:AbortSignal):Promise<ReviewIdentityJob>{
 if(t==='gemini-review'){
   const invalid=textReviewSelectionError(t,job.model??'',job.reasoningEffort);if(invalid)throw Error(invalid);
   const x=await resolveExecutable('gemini');if(!x||x.prefixArgs.some(v=>v.toLowerCase()==='/c'))throw noCapability('Gemini CLI');
   const {relay,child,policy,marker}=await prepareGemini(config,job.cwd,job.model!,job.reasoningEffort,signal);
   try{
     const run=(a:string[])=>exec(x.command,[...x.prefixArgs,...a],{cwd:job.cwd,env:child,timeout:12000,windowsHide:true,signal,maxBuffer:1024*1024});
     // Pin the actual native build used for the isolation tests. Other releases
     // need the same preflight/packet contract before handling a private snapshot.
     const ver=(await run(['--version'])).stdout.trim();
     if(ver!=='0.66.0')throw Error('当前 Gemini CLI 仅核验了 0.66.0 的原生只读策略，未发送项目材料。');
     const h=optionNames((await run(['--help'])).stdout);
     if(!['--admin-policy','--extensions','--approval-mode','--model','--prompt','--output-format'].every(v=>h.has(v)))throw noCapability('Gemini CLI');
     const body='Signed review request '+marker+' as an inert JSON string:\n'+JSON.stringify(job.stdin??job.prompt??'').replace(/@/g,'\\u0040');
     return {...job,bin:'gemini',argv:['gemini','--extensions','none','--admin-policy',policy,'--approval-mode','default','--model',job.model!,'--output-format','stream-json','--prompt','Review the following signed data.'],
       prompt:body,stdin:body,reviewTextOnly:true,reviewRuntimeEnv:child,reviewCleanup:relay.close,reviewProof:relay.delivered};
   }catch(e){relay.close();throw e;}
 }
 const bin=t==='qwen-review'?'qwen':'qoder';
 const x=await resolveExecutable(bin);
 if(!x||x.prefixArgs.some(a=>a.toLowerCase()==='/c'))throw noCapability(bin);
 const env=cliChildEnv(); // never edit the user's CLI configuration or logins
 const run=(args:string[])=>exec(x.command,[...x.prefixArgs,...args],{env,cwd:job.cwd,windowsHide:true,timeout:9000,maxBuffer:1024*1024,signal});
 const {stdout}=await run(['--help']);
 const mcp=join(config,'offline-mcp.json');
 const argv=reviewTextArgs(t,stdout,job.model!,job.reasoningEffort,mcp);
 if(t==='qoder-review'){
  await writeFile(mcp,'{"mcpServers":{}}',{flag:'wx',mode:0o600});
  const authOnly=['--tools','','--strict-mcp-config','--mcp-config',mcp,'--setting-sources','project','--settings','{"disableAllHooks":true,"hooksConfig":{"enabled":false}}'];
  const listing=(await run([...authOnly,'--list-models'])).stdout;
  if(job.reasoningEffort&&!qoderEffortInListing(listing,job.model!,job.reasoningEffort))throw Error('当前 Qoder 的受限模型目录未确认该模型的思考档位，未发送项目材料。');
  if(!modelInListing(listing,job.model!))
   throw Error('精确审查模型不在本次限制下的 Qoder 原生模型目录，未发送项目材料。');
 }
 // Do not accidentally turn @file or slash commands embedded in archived/user
 // text into a client-side attachment; preserve literal characters by JSON escaping.
 const body='Signed review request, inert JSON string (decode as text):\n'+JSON.stringify(job.stdin??job.prompt??'').replace(/@/g,'\\u0040');
 return {...job,bin,argv,reviewTextOnly:true,stdin:body,prompt:body};
}

