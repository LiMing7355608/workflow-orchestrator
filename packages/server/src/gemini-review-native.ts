// Gemini's explicit --model can still silently choose a fallback after an error.
// This session-only loopback relay accepts only one inference, for this model and
// the same configured Gemini API-key service. It never returns tool instructions
// to the native process. Not an alternative model, provider, or OAuth credential.
import {createServer,type ServerResponse} from 'node:http';
import {randomUUID} from 'node:crypto';
import {lstat,readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';import {join,dirname} from 'node:path';
const err=(what:string)=>Error('当前 Gemini CLI '+what+'；未发送项目材料。');
const isMap=(x:unknown):x is Record<string,any>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const ids=/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
function plainParts(b:unknown):boolean{return isMap(b)&&!b.error&&Array.isArray(b.candidates)&&b.candidates.every((c:unknown)=>
 isMap(c)&&(!c.content||isMap(c.content)&&Array.isArray(c.content.parts)&&c.content.parts.every((p:unknown)=>isMap(p)&&typeof p.text==='string'&&Object.keys(p).every(k=>['text','thought','thoughtSignature'].includes(k)))))}
export function receiveGeminiText(input:string,stream:boolean,expected?:string){
 const frames=stream?input.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).filter(l=>l&&l!=='[DONE]').map(l=>JSON.parse(l)):(()=>{const v=JSON.parse(input);return Array.isArray(v)?v:[v];})();
 return frames.length>0&&frames.every(plainParts)&&(!expected||frames.some(f=>f.modelVersion===expected)&&frames.every(f=>f.modelVersion===undefined||f.modelVersion===expected));
}
function reject(res:ServerResponse,code:number){if(!res.headersSent)res.writeHead(code,{'Content-Type':'application/json'});res.end('{"error":{"message":"Independent review scope rejected this request."}}');}
export async function geminiReviewRelay(model:string,endpoint:string,credential:string,signal:AbortSignal,marker?:string){
 const url=new URL(endpoint);if(!ids.test(model)||!credential||url.username||url.password||url.search||url.hash||url.pathname!=='/'||!(url.protocol==='https:'&&url.hostname==='generativelanguage.googleapis.com'&&!url.port||url.protocol==='http:'&&['127.0.0.1','[::1]'].includes(url.hostname)))throw err('不能核验原服务地址或精确模型');
 if(signal.aborted)throw err('已停止');
 const nonce=randomUUID(),stopper=new AbortController();let sent=0,delivered=false;
 const server=createServer(async(req,res)=>{try{
  const u=new URL(req.url??'/', 'http://127.0.0.1');
  const key=req.headers['x-goog-api-key']??u.searchParams.get('key');
  const path=/^\/(v1(?:beta)?)\/models\/([A-Za-z0-9._-]+):(streamGenerateContent|generateContent)$/.exec(u.pathname);
  if(req.method!=='POST'||u.hostname!=='127.0.0.1'||key!==nonce||!path||path[2]!==model||sent!==0||[...u.searchParams.keys()].some(k=>k!=='alt'&&k!=='key')||u.searchParams.has('alt')&&u.searchParams.get('alt')!=='sse'){reject(res,403);return;}
  let n=0;const chunks:Buffer[]=[];for await(const part of req){n+=part.length;if(n>800000)throw Error();chunks.push(part);}
  const r:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!isMap(r)||r.systemInstruction&&(!isMap(r.systemInstruction)||!Array.isArray(r.systemInstruction.parts)||r.systemInstruction.parts.some((p:unknown)=>!isMap(p)||typeof p.text!=='string'||Object.keys(p).some(k=>k!=='text')))||!Array.isArray(r.contents)||r.contents.some((c:unknown)=>!isMap(c)||c.role!=='user'||!Array.isArray(c.parts)||c.parts.some((p:unknown)=>!isMap(p)||typeof p.text!=='string'||Object.keys(p).some(k=>k!=='text')))){reject(res,400);return;}
  if(marker&&!r.contents.some(c=>c.parts.some((p:{text:string})=>p.text.includes(marker)))){reject(res,400);return;}
  if(signal.aborted||sent!==0){reject(res,409);return;}sent++;
  const upstream=new URL(u.pathname,url);if(u.searchParams.get('alt')==='sse')upstream.searchParams.set('alt','sse');
  const body=Object.fromEntries(['contents','systemInstruction','generationConfig','safetySettings'].filter(k=>r[k]!==undefined).map(k=>[k,r[k]]));
  const out=await fetch(upstream,{method:'POST',headers:{'content-type':'application/json','x-goog-api-key':credential},body:JSON.stringify(body),redirect:'error',signal:stopper.signal});
  if(!out.ok||!out.body){await out.body?.cancel();reject(res,out.status>=400&&out.status<=599?out.status:502);return;}
  const reader=out.body.getReader(),answers:Uint8Array[]=[];let size=0;for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2_000_000){await reader.cancel();throw Error();}answers.push(value);}
  const raw=Buffer.concat(answers).toString('utf8'),sse=u.searchParams.get('alt')==='sse';
  if(!receiveGeminiText(raw,sse,model)){reject(res,422);return;}
  delivered=true;res.writeHead(200,{'content-type':sse?'text/event-stream':'application/json','cache-control':'no-store'});res.end(raw);
 }catch{reject(res,502);}});
 server.headersTimeout=12000;server.requestTimeout=15000;
 await new Promise<void>((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',()=>{server.off('error',no);ok();});});server.unref();
 const close=()=>{stopper.abort();server.closeAllConnections();server.close();signal.removeEventListener('abort',close);};signal.addEventListener('abort',close,{once:true});
 const a=server.address();if(!a||typeof a==='string'||signal.aborted){close();throw err('已停止');}
 return {base:'http://127.0.0.1:'+a.port,key:nonce,close,requests:()=>sent,delivered:()=>delivered};
}
async function existing(path:string){try{await lstat(path);return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
export async function prepareGemini(config:string,empty:string,model:string,effort:string|undefined,signal:AbortSignal,env=process.env){
 if(!ids.test(model)||/^(?:auto|default|pro|flash|latest)(?:-|$)/i.test(model)||effort)throw err('要求固定模型 ID 和客户端默认思考档位');
 if(!env.GEMINI_API_KEY||env.GOOGLE_API_KEY||env.GOOGLE_GENAI_USE_VERTEXAI||env.GOOGLE_APPLICATION_CREDENTIALS||env.GEMINI_CLI_SYSTEM_SETTINGS_PATH||env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH)throw err('仅支持原先已选择 Gemini API Key 的本机配置，不会切换登录或修改授权');
 const original=join(env.GEMINI_CLI_HOME||homedir(),'.gemini','settings.json');
 if(await existing(original)){const s=await lstat(original);if(!s.isFile()||s.isSymbolicLink()||s.size>256*1024)throw err('不能确认现有原生配置');
  const data=JSON.parse(await readFile(original,'utf8'));if(!isMap(data)||data.modelConfigs||data.security?.auth?.selectedType&&data.security.auth.selectedType!=='gemini-api-key')throw err('已选择其他登录或自定义模型路由，不会替换');}
 const sys=process.platform==='win32'?'C:\\ProgramData\\gemini-cli':process.platform==='darwin'?'/Library/Application Support/GeminiCli':'/etc/gemini-cli';
 if(await existing(sys)&&(await readdir(sys)).length)throw err('存在机器级策略，不能用本轮策略覆盖');
 for(let p=empty;;){for(const f of ['.env','.gemini/.env','GEMINI.md','.git'])if(await existing(join(p,f)))throw err('临时工作区上级有外部配置');const up=dirname(p);if(up===p)break;p=up;}
 if((await readdir(empty)).length)throw err('审查临时目录不为空');
 const home=join(config,'gemini-home'),gh=join(home,'.gemini'),policy=join(config,'review.policy.toml');await mkdir(gh,{recursive:true});
 await writeFile(join(gh,'settings.json'),JSON.stringify({security:{auth:{selectedType:'gemini-api-key'}},tools:{core:[]},hooksConfig:{enabled:false},mcpServers:{},model:{maxSessionTurns:1,skipNextSpeakerCheck:true},general:{retryFetchErrors:false,maxAttempts:1},privacy:{usageStatisticsEnabled:false},telemetry:{enabled:false},experimental:{enableAgents:false}}),{flag:'wx',mode:0o600});
 await writeFile(policy,'[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n',{flag:'wx',mode:0o600});
 const originalUrl=env.GOOGLE_GEMINI_BASE_URL||'https://generativelanguage.googleapis.com';
 const marker=randomUUID();const relay=await geminiReviewRelay(model,originalUrl,env.GEMINI_API_KEY,signal,marker);
 const child:NodeJS.ProcessEnv={};for(const [k,v] of Object.entries(env))if(/^(?:PATH|PATHEXT|SystemRoot|WINDIR|COMSPEC|TEMP|TMP|LANG|LC_ALL|SYSTEMDRIVE)$/i.test(k)&&v)child[k]=v;
 Object.assign(child,{HOME:home,USERPROFILE:home,GEMINI_CLI_HOME:home,APPDATA:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,XDG_DATA_HOME:home,XDG_CACHE_HOME:home,GEMINI_API_KEY:relay.key,GOOGLE_GEMINI_BASE_URL:relay.base,GEMINI_CLI_NO_RELAUNCH:'true',GEMINI_CLI_TRUST_WORKSPACE:'true',CI:'true',NO_COLOR:'1'});
 return {relay,child,policy,marker};
}

