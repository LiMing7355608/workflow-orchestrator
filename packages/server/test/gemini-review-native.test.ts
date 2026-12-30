import {afterEach,describe,it,expect,vi} from 'vitest';import {createServer,type Server} from 'node:http';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {DEFAULT_AGENT_PROFILES,type RunFacts} from '@orchestrator/core';
import {geminiReviewRelay,receiveGeminiText} from '../src/gemini-review-native.js';
import {invokeIterationReviewer,resolveIterationReviewer} from '../src/iteration-review-agent.js';import {SpawnAgentRunner} from '../src/runners.js';
describe('Gemini same-provider/same-model scope (local inert service only)',()=>{
 const servers:Server[]=[];const clean:Array<()=>void>=[];
 async function fake(fn:(path:string,body:any)=>{status?:number;text:string;type?:string}){const seen:{path:string;body:any}[]=[];const server=createServer(async(req,res)=>{const arr=[];for await(const x of req)arr.push(x);const b=JSON.parse(Buffer.concat(arr).toString('utf8'));seen.push({path:req.url!,body:b});const out=fn(req.url!,b);res.writeHead(out.status??200,{'Content-Type':out.type??'application/json'});res.end(out.text);});servers.push(server);
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const a=server.address();if(!a||typeof a==='string')throw Error();return {endpoint:'http://127.0.0.1:'+a.port,seen};}
 const plain={candidates:[{content:{role:'model',parts:[{text:'PUBLIC'}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:3,candidatesTokenCount:1,totalTokenCount:4},modelVersion:'gemini-2.5-flash'};
 const payload={contents:[{role:'user',parts:[{text:'SIGNED_MATERIAL'}]}],tools:[{functionDeclarations:[{name:'shell'}]}],toolConfig:{anything:true}};
 afterEach(()=>{for(const fn of clean.splice(0))fn();for(const s of servers.splice(0)){s.closeAllConnections();s.close();}vi.unstubAllEnvs();});
 it('drops tool schemas, permits exactly one request, rejects other model, redirects/counters and wrong key',async()=>{
  const f=await fake(()=>({text:JSON.stringify({...plain,modelVersion:'fixed'})})),g=await geminiReviewRelay('fixed',f.endpoint,'dummy-only',new AbortController().signal);clean.push(g.close);
  const go=(m:string,k:string=g.key)=>fetch(g.base+'/v1beta/models/'+m+':generateContent',{method:'POST',headers:{'content-type':'application/json','x-goog-api-key':k},body:JSON.stringify(payload)});
  expect((await go('other')).status).toBe(403);expect((await go('fixed','wrong')).status).toBe(403);expect(f.seen).toHaveLength(0);
  expect((await go('fixed')).status).toBe(200);expect(g.delivered()).toBe(true);expect(f.seen).toHaveLength(1);expect(f.seen[0]!.body.tools).toBeUndefined();expect(f.seen[0]!.body.toolConfig).toBeUndefined();expect((await go('fixed')).status).toBe(403);
 });
 it('never forwards a tools-bearing model answer to the CLI',()=>{const bad={candidates:[{content:{parts:[{functionCall:{name:'shell'}}]}}]};
  expect(receiveGeminiText(JSON.stringify({...plain,modelVersion:'wrong'}),false,'fixed')).toBe(false);expect(receiveGeminiText(JSON.stringify({...plain,modelVersion:undefined}),false,'fixed')).toBe(false);expect(receiveGeminiText(JSON.stringify(bad),false)).toBe(false);expect(receiveGeminiText('data: '+JSON.stringify(bad)+'\n\n',true)).toBe(false);expect(receiveGeminiText('data: '+JSON.stringify(plain)+'\n\n',true)).toBe(true);});
 it.skipIf(!process.env.TEST_INSTALLED_GEMINI_REVIEW)('installed 0.66.0 CLI -> loopback only, accepted public final, one original-model request',async()=>{
  const root=await mkdtemp(join(tmpdir(),'gemini-review-proof-'));try{
   const e=await fake((_path,_b)=>({text:'data: '+JSON.stringify(plain)+'\n\n',type:'text/event-stream'}));const actualHome=join(root,'fake-user');await mkdir(join(actualHome,'.gemini'),{recursive:true});await writeFile(join(actualHome,'.gemini','settings.json'),JSON.stringify({security:{auth:{selectedType:'gemini-api-key'}}}));
   for(const v of ['GOOGLE_API_KEY','GOOGLE_APPLICATION_CREDENTIALS','GOOGLE_GENAI_USE_VERTEXAI','GEMINI_CLI_SYSTEM_SETTINGS_PATH','GEMINI_CLI_SYSTEM_DEFAULTS_PATH'])vi.stubEnv(v,undefined);
   vi.stubEnv('GEMINI_CLI_HOME',actualHome);vi.stubEnv('GEMINI_API_KEY','SYNTHETIC_LOCAL_TEST_KEY');vi.stubEnv('GOOGLE_GEMINI_BASE_URL',e.endpoint);
   const profile={...DEFAULT_AGENT_PROFILES.find(x=>x.id==='gemini')!,enabled:true,availability:'ready' as const},catalog=[profile],run={nodes:{}} as RunFacts;const providers={get:()=>undefined,resolveProvider:async()=>undefined};
   const selection=resolveIterationReviewer(run,catalog,providers,{agentId:'gemini',model:'gemini-2.5-flash'});if(!('reviewer'in selection))throw Error(selection.reason);
   const r=await invokeIterationReviewer(selection.reviewer,'SIGNED_MATERIAL: respond with PUBLIC.','native-offline-probe',AbortSignal.timeout(45000),{mode:'real',providers,current:()=>({run,catalog}),pool:{withSlot:(_j:any,f:any)=>f(new SpawnAgentRunner())} as any});
   expect(r.ok,('error' in r ? r.error : '')).toBe(true);expect({result:r,observed:e.seen.map(x=>({path:x.path,fields:Object.keys(x.body)}))}).toMatchObject({result:{ok:true,output:'PUBLIC',reportedModel:'gemini-2.5-flash'},observed:[{path:'/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse'}]});
   expect(e.seen[0]!.body.tools).toBeUndefined();
  }finally{await rm(root,{recursive:true,force:true,maxRetries:3});}
 },85000);
});

