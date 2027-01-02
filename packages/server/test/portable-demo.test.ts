import {expect,it} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,realpath,writeFile,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {portableApp,openPortableArchive} from '../src/portable-demo.js';
const run1='run-my70krft-bf30d492',run2='run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420',meeting='meeting-11111111-1111-4111-8111-111111111111';
it('portable path is opt-in, exact historical IDs, true downloadable bytes, query filtering; no historical mutations',async()=>{
 const temp=await realpath(await mkdtemp(join(tmpdir(),'portable-clone-'))),root=join(temp,'demo-projects','smart-library-os'),web=join(temp,'packages','web','dist');await mkdir(root,{recursive:true});await mkdir(join(web,'assets'),{recursive:true});
 const rows:any[]=[];const save=async(path:string,value:unknown)=>{const b=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value));await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),b);rows.push({path,bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')});};
 const a={id:run1,status:'completed'},b={id:run2,status:'completed',conditionalDelivery:{formalStatus:'not-accepted',status:'conditional-completed'}},m={id:meeting,status:'complete'};
 const responses:any={'/api/runs':'runs/index.json',['/api/runs/'+run1]:'runs/v1.json',['/api/runs/'+run2]:'runs/v2.json','/api/meetings':'meetings/index.json',['/api/meetings/'+meeting]:'meetings/history.json',['/api/runs/'+run1+'/token-usage']:'runs/'+run1+'/token-usage.json',['/api/runs/'+run2+'/nodes/review/file?revision=r1&path=readme.md']:'files/readme.md'};
 await save('runs/index.json',[a,b]);await save('runs/v1.json',a);await save('runs/v2.json',b);await save('meetings/index.json',[m]);await save('meetings/history.json',m);
 await save('runs/'+run1+'/token-usage.json',{tracked:2,agents:[{id:'agent1',label:'actual label'}],rows:[
  {id:'native2',agentId:'agent1',title:'review',status:'failed',tokens:{total:17}},{id:'native1',agentId:'agent1',title:'implement',status:'completed',tokens:{total:12}}
 ]});const bytes=Buffer.from('published archive bytes');await save('files/delivery.zip',bytes);await save('files/readme.md',Buffer.from('exact publication'));
 const manifest={schema:'workflow-portable-showcase-v1',files:rows,runs:[{id:run1,version:'V1'},{id:run2,version:'V2'}],meetings:[{id:meeting}],responses,artifacts:[{runId:run2,path:'files/delivery.zip',title:'actual package'}]};
 await writeFile(join(root,'manifest.json'),JSON.stringify(manifest));await writeFile(join(web,'index.html'),'<html><head></head><body>actual app shell</body></html>');await writeFile(join(web,'assets','chunk.js'),'const ready=1;');
 const old=await readFile(join(root,'manifest.json'));const {app}=await portableApp(root,web);
 try{
  const headers={host:'localhost'};const get=(url:string)=>app.inject({url,headers,remoteAddress:'127.0.0.1'});
  expect((await get('/showcase')).body).toContain(run2);expect((await get('/runs/'+run1)).body).toContain('workflow-portable-showcase');
  expect((await get('/assets/chunk.js')).body).toContain('ready=1');
  expect((await get('/api/runs')).json()).toEqual([a,b]);expect((await get('/api/runs/'+run2)).json().conditionalDelivery.formalStatus).toBe('not-accepted');
  expect((await get('/api/meetings/'+meeting)).json()).toEqual(m);
  expect((await get('/api/runs/'+run1+'/token-usage?status=failed&limit=1')).json()).toMatchObject({total:17,matched:1,rows:[{id:'native2'}]});
  expect((await get('/api/runs/'+run2+'/nodes/review/file?path=readme.md&revision=r1')).body).toBe('exact publication');
  expect((await get('/api/portable-demo/file?path=files%2Fdelivery.zip')).rawPayload).toEqual(bytes);
  expect((await get('/api/portable-demo/file?path=runs%2Fv1.json')).statusCode).toBe(404);
  expect((await get('/api/portable-demo/file?path=..%2Fprivate')).statusCode).toBe(404);
  expect((await app.inject({method:'POST',url:'/api/runs/'+run1+'/resume',headers,remoteAddress:'127.0.0.1'})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url:'/api/meetings/'+meeting+'/continue',headers,remoteAddress:'127.0.0.1'})).statusCode).toBe(403);
  expect((await app.inject({url:'/api/runs',headers:{host:'localhost',origin:'https://hostile.test','sec-fetch-site':'cross-site'},remoteAddress:'127.0.0.1'})).statusCode).toBe(403);
  await writeFile(join(root,'files/delivery.zip'),'tampered');expect((await get('/api/portable-demo/file?path=files%2Fdelivery.zip')).statusCode).toBe(409);
  await expect(openPortableArchive(root)).rejects.toThrow();
  expect(await readFile(join(root,'manifest.json'))).toEqual(old);
 }finally{await app.close();await rm(temp,{recursive:true,force:true});}
});
