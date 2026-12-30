// Host-only reviewer adapters. All clients read the redacted, signed archive projection
// supplied in the prompt. Never give the original checkout, env files, or V1 service to a CLI.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,writeFile,readFile,lstat,realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {DEFAULT_AGENT_PROFILES,type AgentProfile,type AgentRunRequest} from '@orchestrator/core';
import {parseDocument} from 'yaml';
import {resolveExecutable} from './probe.js';
import {listClaudeModels} from './runners/claude-sdk.js';
import {cliChildEnv} from './runners/child-env.js';
const runFile=promisify(execFile);
export {isReviewModel} from './iteration-review-model.js';
export type NativeReviewerTransport='codex-review'|'dsh-review'|'codebuddy-review'|'claude-review';
export function nativeReviewTransport(a:AgentProfile):NativeReviewerTransport|undefined{
  const route=({codex:'codex-review','dsh-acp':'dsh-review',workbuddy:'codebuddy-review',claude:'claude-review'} as const)[a.id as 'codex'|'dsh-acp'|'workbuddy'|'claude'];
  if(!route)return;
  const base=DEFAULT_AGENT_PROFILES.find(p=>p.id===a.id);
  if(!base||a.transport!==base.transport||a.launch.bin!==base.launch.bin||a.launch.parser!==base.launch.parser||a.cliModelCatalog!==base.cliModelCatalog)return;
  return route;
}
export const isNativeReview=(t:string):t is NativeReviewerTransport=>['codex-review','dsh-review','codebuddy-review','claude-review'].includes(t);
async function launcher(bin:string,flags:string[],cwd:string,env:NodeJS.ProcessEnv,signal:AbortSignal){
  const x=await resolveExecutable(bin);
  if(!x||x.prefixArgs.some(v=>v.toLowerCase()==='/c'))throw new Error('当前客户端没有可安全传参的原生入口。');
  const {stdout}=await runFile(x.command,[...x.prefixArgs,...flags],{cwd,env:cliChildEnv(env),windowsHide:true,timeout:12_000,maxBuffer:1024*1024,signal});
  return stdout;
}
export function codeBuddyReviewArgs(help:string, model:string, effort?:string){
  const flags=new Set([...help.matchAll(/^\s*(?:-\w,\s*)?(--[\w-]+)(?:\s|$)/gm)].map(m=>m[1]));
  const required=['--print','--tools','--strict-mcp-config','--mcp-config','--setting-sources','--settings','--permission-mode','--no-session-persistence','--max-turns','--model'];
  if(!required.every(f=>flags.has(f))||!/(?:Use\s+""\s+to\s+disable\s+all|disable all[^.\n]*tools)/i.test(help))throw Error('当前 CodeBuddy 版本未确认支持关闭工具、扩展与持久化。');
  const ids=/^\s*--model\s+[^\n]*Currently supported:\s*\(([^)]+)\)/mi.exec(help)?.[1]?.split(',').map(s=>s.trim());
  if(!ids?.includes(model))throw Error('精确审查模型不在此 CodeBuddy 原生目录，未发送调用。');
  const levels=/^\s*--effort\s+[^\n]*\(([^)]+)\)/mi.exec(help)?.[1]?.split(',').map(s=>s.trim());
  if(effort&&!levels?.includes(effort))throw Error('精确审查模型或思考档位未由本机确认。');
  return ['codebuddy','-p','--output-format','stream-json','--verbose','--model',model,'--tools','','--permission-mode','dontAsk',
    '--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--setting-sources','project','--settings','{"disableAllHooks":true}',
    '--max-turns','1','--no-session-persistence']; // withReasoning adds the selected --effort once.
}
// The shipped DSH ACP kernel includes filesystem, shell, MCP and writable session
// providers. Use an independent home/agent root with an explicit set of kernel
// services. No user plugin or profile executable is copied into this context.
const kept:Record<string,string>=Object.fromEntries(Object.entries({
  timer:'cordis-plugin-timer',llm:'dsh-llm',session:'dsh-session','session-log-deepseek':'dsh-session-log-deepseek',
  'session-title':'dsh-session-title',agent:'dsh-agent','session-persistence-jsonl':'dsh-session-persistence-jsonl',
  'session-projection':'dsh-session-projection','working-directory':'dsh-working-directory',
  'system-prompt':'dsh-system-prompt',tools:'dsh-tools','agent-loop':'dsh-agent-loop',
  'tool-executor-native':'dsh-tool-executor-native','credentials':'dsh-credentials-local',authorization:'dsh-authorization',
  'deepseek-account':'dsh-deepseek-account-platform','deepseek-llm-api-extensions':'dsh-deepseek-llm-api-extensions',
  'llm-deepseek':'dsh-llm-deepseek-api-key','llm-deepseek-account':'dsh-llm-deepseek-account',
  'acp':'dsh-acp','acp-app-startup':'dsh-acp-app'
}).map(([id,name])=>[id,'@deepseek-ai/'+name]));
type Row={id:string;name:string;disabled?:unknown;config?:unknown};
const isRec=(x:unknown):x is Record<string,unknown>=>typeof x==='object'&&x!==null&&!Array.isArray(x);
export function dshRows(text:string):Row[]{
  // Parse data only. Unknown tags (including Cordis !!js) remain inert; values
  // from untrusted profile layers are never compiled as JS or shell arguments.
  const doc=parseDocument(text,{schema:'core',uniqueKeys:true});if(doc.errors.length)throw Error('无法核实 DSH 原生配置。');
  const x:unknown=doc.toJS({maxAliasCount:0});
  if(!Array.isArray(x)||x.length<1||x.length>512||x.some(r=>!isRec(r)||typeof r.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(r.id)||typeof r.name!=='string')
    ||new Set(x.map(r=>r.id)).size!==x.length)throw Error('无法核实 DSH 原生配置。');
  return x as Row[];
}
// Inspect only the original profile's three declarative inputs. Never start
// the real home merely to dump config (DSH rewrites its generated YAML at boot).
async function originalRows(shipped:Row[],home:string):Promise<Row[]>{
  const profile=join(home,'profiles','acp'),blocked=()=>Error('所选 DSH 使用自定义启动配置，无法安全固定原生审查模型。');
  async function get(file:string){const p=join(profile,file);let st;try{st=await lstat(p)}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw blocked()}
    if(!st.isFile()||st.size>256*1024)throw blocked();const root=await realpath(home),rel=relative(root,await realpath(p));
    if(isAbsolute(rel)||rel.startsWith('..'))throw blocked();return readFile(p,'utf8');}
  function data(text:string){const doc=parseDocument(text,{schema:'core',uniqueKeys:true});if(doc.errors.length||doc.warnings.length)throw blocked();return doc.toJS({maxAliasCount:0}) as unknown}
  const pkg=await get('package.json');if(pkg){const x=JSON.parse(pkg);if(!isRec(x)||Object.keys(x).some(k=>!['name','private','dependencies','dsh'].includes(k))||
    JSON.stringify(x.dependencies??{})!=='{}'||JSON.stringify(x.dsh)!==JSON.stringify({profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-acp-app']}}))throw blocked();}
  const base=await get('cordis.yml');if(base&&JSON.stringify(data(base))!=='[]')throw blocked();
  const cfg=await get('cordis.patch.yml');if(!cfg)return shipped;
  const raw=data(cfg);if(!Array.isArray(raw)||raw.length>256||new Set(raw.map(x=>x?.id)).size!==raw.length)throw blocked();
  const source=shipped.map(x=>({...x}));
  for(const r of raw){if(!isRec(r)||typeof r.id!=='string'||Object.keys(r).some(k=>!['id','name','config','disabled'].includes(k)))throw blocked();
    const row=source.find(x=>x.id===r.id);if(!row||('name' in r&&row.name!==r.name)||('disabled' in r&&typeof r.disabled!=='boolean')||('config' in r&&!isRec(r.config)))throw blocked();
    if(r.id==='agent-default-model')continue;// the user's explicit selector wins, never use global default
    if(r.id in kept&&!['llm-deepseek','llm-deepseek-account','credentials'].includes(r.id))throw blocked();
    if(r.id in kept){if(r.config)row.config={...(isRec(row.config)?row.config:{}),...r.config};if('disabled' in r)row.disabled=r.disabled;}
  }
  return source;
}
const getRoute=(r:Row[],id:string)=>{const v=r.find(x=>x.id===id);if(!v||v.name!==kept[id]||v.disabled===true)throw Error('精确审查模型的 DSH 提供方未启用。');return v;};
export function dshOverlay(shipped:Row[],original:Row[],model:string,originalHome:string){
  const pair:unknown=JSON.parse(model);
  if(!Array.isArray(pair)||!['deepseek-official','deepseek-account'].includes(pair[0]))throw Error('精确审查模型未绑定支持的 DeepSeek 原生提供方。');
  const provider=pair[0]==='deepseek-official'?'llm-deepseek':'llm-deepseek-account';
  const trustedProvider=getRoute(shipped,provider),actual=getRoute(original,provider);
  // Custom URL/key routing must never be silently reset to the factory endpoint.
  // Common declarative provider overrides can be transferred without copying keys.
  const a=actual.config??{},b=trustedProvider.config??{};
  if(!isRec(a)||!isRec(b))throw Error('精确审查模型的提供方配置不能安全固定。');
  const changed=Object.keys(a).filter(k=>JSON.stringify(a[k])!==JSON.stringify(b[k]));
  const allowed=new Set(['baseURL','apiKeyEnv','modelsMaxAgeMs','modelsTimeoutMs','streamIdleTimeoutMs','defaultContextWindow','maxTokens']);
  if(changed.some(k=>!allowed.has(k)|| (k==='baseURL'?!safeUrl(a[k]):k==='apiKeyEnv'?!/^[A-Z][A-Z0-9_]{0,90}$/.test(String(a[k])):typeof a[k]!=='number'))||Object.keys(b).some(k=>!(k in a)))throw Error('精确审查模型的自定义提供方设置无法安全复用。');
  const creds=getRoute(original,'credentials'), baseCreds=getRoute(shipped,'credentials');
  if(JSON.stringify(creds.config??{})!==JSON.stringify(baseCreds.config??{}))throw Error('所选 DSH 使用自定义凭证位置，不能静默改用默认。');
  const out:Array<Record<string,unknown>>=[];
  for(const row of shipped){
    if(kept[row.id]!==row.name||['llm-deepseek','llm-deepseek-account'].includes(row.id)&&row.id!==provider)out.push({id:row.id,disabled:true});
  }
  for(const id of Object.keys(kept))if(!shipped.some(r=>r.id===id&&r.name===kept[id]))throw Error('当前 DSH 版本的协议或插件清单不同，已停止。');
  out.push({id:'credentials',config:{dshHome:originalHome,watch:false}},{id:'system-prompt',config:{includeHarnessIdentity:false,includeRuntimeContext:false,personaPrefix:'仅根据工作台提供的签收快照进行只读迭代审查。'}});
  if(changed.length)out.push({id:provider,config:Object.fromEntries(changed.map(k=>[k,a[k]]))});
  return out;
}
function safeUrl(x:unknown){if(typeof x!=='string')return false;try{const u=new URL(x);return !u.username&&!u.password&&!u.search&&!u.hash&&(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname));}catch{return false;}}
export async function prepareNativeReview(t:NativeReviewerTransport,job:AgentRunRequest,config:string,signal:AbortSignal):Promise<AgentRunRequest>{
  const checked={...job,reviewTextOnly:true as const}; // host-owned, never accepted from HTTP
  if(t==='codex-review')return {...checked,bin:'codex',argv:['codex']};
  if(t==='claude-review'){
    const supported=new Set(['low','medium','high','xhigh','max']);
    if(!job.model||/^(?:default|sonnet|opus|haiku|best|inherit)(?:\[.*\])?$/i.test(job.model)||job.reasoningEffort&&!supported.has(job.reasoningEffort))throw Error('精确审查模型和档位必须可固定，不能使用自动别名。');
    const db=await listClaudeModels(job.cwd,job.model,true),m=db.models.find(x=>x.id===job.model);
    if(!m||job.reasoningEffort&&!m.reasoning?.levels.some(l=>l.id===job.reasoningEffort))throw Error('精确审查模型或思考档位未由 Claude SDK 原生目录确认。');
    return {...checked,bin:'claude',argv:['claude']};
  }
  if(t==='codebuddy-review')return {...checked,bin:'codebuddy',argv:codeBuddyReviewArgs(await launcher('codebuddy',['--help'],job.cwd,process.env,signal),job.model!,job.reasoningEffort)};
  const home=join(config,'dsh');await mkdir(home);const agents=join(config,'empty-agents');await mkdir(agents);
  const originalHome=resolve(process.env.DSH_HOME?.trim()||join(homedir(),'.dsh'));
  const env={...process.env,DSH_HOME:home,DSH_AGENTS_HOME:agents,DSH_PERMISSION_MODE:'read-only'};
  const flags=['--profile','acp'];
  const base=dshRows(await launcher('dsh',[...flags,'--dump-config'],job.cwd,env,signal));
  const patch=join(config,'read-only.patch.yaml');const overlay=dshOverlay(base,await originalRows(base,originalHome),job.model!,originalHome);
  await writeFile(patch,JSON.stringify(overlay),{flag:'wx',mode:0o600});
  const args=[...flags,'--patch',patch];
  const effective=dshRows(await launcher('dsh',[...args,'--dump-config'],job.cwd,env,signal));
  if(effective.some(r=>r.disabled!==true&&kept[r.id]!==r.name))throw Error('无法核实 DSH 只读工具边界。');
  return {...checked,bin:'dsh',argv:['dsh',...args],reviewDshHome:home,reviewDshAgents:agents};
}
