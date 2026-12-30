import Fastify from 'fastify';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {emptyState,reduce,type OrchestratorEvent} from '@orchestrator/core';
import type {RunStore} from '../src/store';
import {readShowcase,registerShowcaseDelivery} from '../src/showcase-delivery';
import {setTimeout as delay} from 'node:timers/promises';
const root=process.env.SHOWCASE_ROOT;
it.skipIf(!root || !process.env.SHOWCASE_LIVE)('starts both real independently packaged showcase sources with isolated data and health, then stops only owned sessions',async()=>{
 const ids=['run-my70krft-bf30d492','run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420'];
 const ledger=new Map<string,Buffer>(),events=new Map<string,OrchestratorEvent[]>();const state=emptyState();
 for(const id of ids){const b=await readFile(join(root!,'.workflow-orchestrator','runs',id,'events.jsonl'));ledger.set(id,b);const e=b.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(x=>x.trim()).map(x=>JSON.parse(x)) as OrchestratorEvent[];events.set(id,e);Object.assign(state.runs,e.reduce(reduce,emptyState()).runs);}
 const store={snapshot:state,eventsForRun:(id:string)=>events.get(id)??[],projectWorkspace:()=>root,isUnavailable:()=>false,recoveryIssue:()=>undefined,wasDeleted:()=>false} as unknown as RunStore;
 const app=Fastify();const scope=registerShowcaseDelivery(app,store),results:any[]=[],headers={host:'127.0.0.1'},sessions=new Map<string,string>();
 try{
  await Promise.all(ids.map(async id=>{const d=await readShowcase(store,id);expect(d).toBeDefined();const start=await app.inject({method:'POST',url:'/api/runs/'+id+'/showcase/runtime/start',headers,payload:{pin:d!.pin,approved:true}});expect(start.statusCode,start.body).toBe(202);sessions.set(id,start.json().sessionId);}));
  await Promise.all(ids.map(async id=>{const start=Date.now(),route='/api/runs/'+id+'/showcase';let v:any;
   do{await delay(1000);const response=await app.inject({url:route,headers});v=response.json().runtime;if(['running','failed'].includes(v?.state))break;}while(Date.now()-start<135000);
   expect(v?.state,JSON.stringify(v?.logs?.slice(-12))).toBe('running');const url=v.url;expect(new URL(url).port).not.toBe('8000');expect(new URL(url).port).not.toBe('63177');const health=await fetch(new URL('/api/v1/health',url)),home=await fetch(url);expect(health.status).toBe(200);expect(home.status).toBe(200);const status=await health.json() as {status:string};expect(status.status).toBe('ok');results.push({id,url,health:status.status,elapsedMs:Date.now()-start});
  }));
  expect(results[0]?.url).not.toBe(results[1]?.url);
 }finally{for(const [id,sessionId] of sessions){const stop=await app.inject({method:'POST',url:'/api/runs/'+id+'/showcase/runtime/stop',headers,payload:{sessionId}});expect(stop.statusCode).toBe(200);expect(scope.isRuntimeActive(id)).toBe(false)}await app.close();}
 for(const id of ids)expect((await readFile(join(root!,'.workflow-orchestrator','runs',id,'events.jsonl'))).equals(ledger.get(id)!)).toBe(true);
 await writeFile(join(process.env.SHOWCASE_QA!,'both-platform-live-proof.json'),JSON.stringify({results,bothOwnedStopped:true,originalJournalsUnchanged:true},null,2),{flag:'wx'});
},160000);
