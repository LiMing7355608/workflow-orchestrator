import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { inflateRawSync } from 'node:zlib';
import { join } from 'node:path';
import type { AgentRunner } from '@orchestrator/core';
import { expect, it, vi } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';

const implement = (id:string, file:string) => ({id,type:'implement',title:id,agentId:'codex',files:[file],deliverables:[{path:file,description:file}],acceptance:['Read the committed file']});
const review = (id:string, upstream:string) => ({id,type:'review',title:id,agentId:'codex',dependsOn:[upstream],acceptance:['Inspect and verify the artifact']});
const edges = (nodes:string[]) => [{id:'gate',title:'Human acceptance',type:'approval',executor:'tester',dependsOn:nodes},
  {id:'release',title:'Integrate and deliver',type:'route',action:'merge',dependsOn:['gate']}];
const v1={title:'Parallel website',nodes:[implement('page','index.html'),implement('notes','notes.md'),review('page-check','page'),review('notes-check','notes'),{...implement('pack','manifest.txt'),dependsOn:['page-check','notes-check']},review('pack-check','pack'),...edges(['pack-check'])]};
const v2={title:'Extend verified baseline',nodes:[implement('extend','index.html'),review('extension-check','extend'),...edges(['extension-check'])]};
const git=(cwd:string,...args:string[])=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',windowsHide:true}).trim();
const wait=async(check:()=>void)=>vi.waitFor(check,{timeout:30_000,interval:50});

// Inspect the actual downloaded classic ZIP fixture in memory (no platform unzip dependency).
function zipFile(zip: Buffer, name: string): string {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  let pos = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    expect(zip.readUInt32LE(pos)).toBe(0x02014b50);
    const n = zip.readUInt16LE(pos + 28), extra = zip.readUInt16LE(pos + 30), comment = zip.readUInt16LE(pos + 32);
    if (zip.toString('utf8', pos + 46, pos + 46 + n) === name) {
      const local = zip.readUInt32LE(pos + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      return inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(pos + 20))).toString('utf8');
    }
    pos += 46 + n + extra + comment;
  }
  throw new Error('Missing ZIP entry: ' + name);
}
it('parallel DAG → deterministic rejection/rework → active cancellation + server restart → approved release → V2 from immutable V1',async()=>{
  const base=await mkdtemp(join(tmpdir(),'wo-complex-e2e-'));
  const repo=join(base,'project'),logPath=join(base,'store','events.jsonl');
  let app: AppContext|undefined;
  let phase='initialize';
  const calls:string[]=[]; const worktreeRoots=new Map<string,string>(); const pagesSeen:string[]=[]; const reviewedShas:string[]=[]; let enteredPack=false; let abortedPack=false;
  try {
    vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','git');vi.stubEnv('AGENT_WORKTREE_DIR',undefined);
    execFileSync('git',['init','-q',repo]);git(repo,'config','user.name','Fixture');git(repo,'config','user.email','fixture@example.invalid');
    await writeFile(join(repo,'base.txt'),'untouched');git(repo,'add','base.txt');git(repo,'-c','commit.gpgsign=false','commit','-qm','seed');
    const initial=git(repo,'rev-parse','HEAD');
    const runner:AgentRunner={async run(req,onChunk){
      const prompt=req.prompt??req.stdin??req.argv.join(' ');calls.push(req.nodeId);
      let answer:string;
      if(prompt.includes('PLANNER_OUTPUT_JSON')){expect(req.supervisorControl).toBe(true);answer=JSON.stringify(v2);}
      else if(req.nodeId==='supervisor:read-only')answer=JSON.stringify({message:'等待用户确认交付。'});
      else if(prompt.includes('WORKFLOW_PLAN_CHECK_JSON')) answer=JSON.stringify({summary:'checked',findings:[]});
      else if(req.nodeId==='page'){
        worktreeRoots.set('page',req.cwd);
        const redo=calls.filter(x=>x==='page').length>1;
        if(redo) {
          expect(prompt).toContain('include V1-FIXED');
          const currentRun = Object.values(app!.store.snapshot.runs).find(run => run.nodes.page?.startedAt);
          expect(currentRun).toBeDefined();
          const duringRetry = await app!.app.inject('/api/runs/'+currentRun!.id+'/nodes/page/artifact');
          expect(duringRetry.statusCode).toBe(404);
        }
        await writeFile(join(req.cwd,'index.html'),redo?'<title>V1-FIXED</title>':'<title>DRAFT</title>');answer='saved page';
      }else if(req.nodeId==='notes'){
        worktreeRoots.set('notes',req.cwd);await writeFile(join(req.cwd,'notes.md'),'independent evidence');answer='saved notes';
      }else if(req.nodeId==='page-check'){
        const html=await readFile(join(req.cwd,'index.html'),'utf8');pagesSeen.push(html);reviewedShas.push(git(req.cwd,'rev-parse','HEAD'));
        answer=html.includes('V1-FIXED')?'verified\nVERDICT: APPROVED':'please include V1-FIXED\nVERDICT: CHANGES_REQUESTED';
      }else if(req.nodeId==='notes-check'){
        expect(await readFile(join(req.cwd,'notes.md'),'utf8')).toBe('independent evidence');answer='verified\nVERDICT: APPROVED';
      }else if(req.nodeId==='pack'){
        if(!enteredPack){
          enteredPack=true;
          await new Promise<void>((resolve,reject)=>{
            const timeout=setTimeout(()=>reject(new Error('fixture did not receive stop')),15_000);
            const stop=()=>{clearTimeout(timeout);abortedPack=true;resolve();};
            if(req.signal?.aborted)stop();else req.signal?.addEventListener('abort',stop,{once:true});
          });
          return {ok:false,exitCode:null,cancelled:true,output:''};
        }
        expect(await readFile(join(req.cwd,'index.html'),'utf8')).toContain('V1-FIXED');
        await writeFile(join(req.cwd,'manifest.txt'),'verified');answer='ready';
      }else if(req.nodeId==='pack-check'){
        expect(await readFile(join(req.cwd,'manifest.txt'),'utf8')).toBe('verified');answer='verified\nVERDICT: APPROVED';
      }else if(req.nodeId==='extend'){
        expect(await readFile(join(req.cwd,'notes.md'),'utf8')).toBe('independent evidence');
        expect(await readFile(join(req.cwd,'index.html'),'utf8')).toContain('V1-FIXED');
        await writeFile(join(req.cwd,'index.html'),'<title>V2</title>');answer='extended';
      }else if(req.nodeId==='extension-check'){
        expect(await readFile(join(req.cwd,'index.html'),'utf8')).toContain('V2');answer='verified\nVERDICT: APPROVED';
      }else throw Error('unexpected fixture dispatch: '+req.nodeId);
      const chunk=JSON.stringify({type:'item.completed',item:{type:'agent_message',text:answer}});
      onChunk(chunk+'\n');return {ok:true,exitCode:0,output:chunk};
    }};
    const boot=()=>buildApp({logPath,logger:false,runner});
    app=await boot();
    const post=async(url:string,payload?:object)=>app!.app.inject({method:'POST',url,...(payload?{payload}:{})});
    const accepted=async(id:string)=>{const r=await post('/api/runs/'+id+'/nodes/gate/approval',{expectedApprovalId:(await app!.app.inject('/api/runs/'+id)).json().pendingApprovals[0].id,decision:'approve',actor:'fixture operator'});expect(r.statusCode,r.body).toBe(200);};
    const gate=async(id:string)=>wait(()=>expect(app!.store.snapshot.approvals.some(a=>a.runId===id&&a.status==='pending'&&a.nodeId==='gate')).toBe(true));
    const finished=async(id:string)=>wait(()=>expect(app!.store.snapshot.runs[id]?.completedAt).toBeTruthy());
    phase='V1 branches and rejection';
    const created=await post('/api/runs',{workspaceRoot:repo,title:v1.title,goal:'Deliver website',plannerAgentId:'codex',reviewAgentId:'codex',implementAgentId:'codex',concurrency:2,requireDeliverables:true,dag:v1});
    expect(created.statusCode,created.body).toBe(201);const first=created.json().id;
    await wait(()=>expect(enteredPack).toBe(true));
    expect(worktreeRoots.get('page')).not.toBe(worktreeRoots.get('notes'));
    expect(pagesSeen).toEqual(['<title>DRAFT</title>','<title>V1-FIXED</title>']);
    expect(calls.filter(x=>x==='notes')).toHaveLength(1);
    expect(app.store.eventsForRun(first).filter(e=>e.type==='review.verdict'&&e.nodeId==='page-check').map(e=>'verdict' in e&&e.verdict)).toEqual(['changes_requested','approved']);
    const publishedPages=app.store.eventsForRun(first).flatMap(e=>e.type==='node.completed'&&e.nodeId==='page'?[e.publishedCommit]:[]);
    expect(reviewedShas).toEqual(publishedPages);expect(new Set(reviewedShas).size).toBe(2);
    const recorded = app.store.snapshot.runs[first]?.nodes;
    const reviewedDispatch = recorded?.['page-check']?.dispatch;
    expect(recorded?.page?.dispatch).toMatchObject({trigger:'automatic',agentId:'codex',policy:'accept-edits'});
    expect(reviewedDispatch).toMatchObject({trigger:'automatic',agentId:'codex',policy:'default'});
    expect(recorded?.['page-check']?.verdict).toBe('approved');
    expect(recorded?.page?.handoff).toMatchObject({ version:1, declared:{writeFiles:['index.html'],acceptance:['Read the committed file']},
      observed:{publishedCommit:publishedPages.at(-1),delivery:{files:[{path:'index.html'}]}} });
    expect(recorded?.['page-check']?.handoff?.consumedInputs).toEqual([{ nodeId:'page', commit:publishedPages.at(-1) }]);
    const diffUrl='/api/runs/'+first+'/nodes/page/artifact';
    const assertPageDiff=async()=>{
      const response=await app!.app.inject(diffUrl);
      expect(response.statusCode).toBe(200);
      const view=response.json();
      expect(view.scope).toBe('published');
      expect(view.comparison).toMatchObject({baseCommit:initial, commit:publishedPages.at(-1)});
      expect(view.diff).toContain('+<title>V1-FIXED</title>');
      expect(view.diff).not.toContain('DRAFT');
    };
    const attemptUrl='/api/runs/'+first+'/nodes/page/attempts';
    const historyCheck=async()=>{
      const get=async(path:string)=>(await app!.app.inject(path)).json();
      const history=await get(attemptUrl);
      expect(history.attempts.map((a:{number:number;commit:string;scope:string})=>[a.number,a.commit,a.scope]))
        .toEqual([[1,publishedPages[0],'published'],[2,publishedPages[1],'published']]);
      expect(history.recovery.mode).toBe('fresh'); // fixture never emitted a native session
      const one=await get(attemptUrl+'/1/diff'),two=await get(attemptUrl+'/2/diff');
      expect(one.source).toBe('attempt'); expect(one.diff).toContain('+<title>DRAFT</title>');
      expect(two.source).toBe('attempt'); expect(two.diff).toContain('+<title>V1-FIXED</title>');
      const patch=await get(attemptUrl+'/compare?from=1&to=2');
      expect(patch).toMatchObject({scope:'commit-to-commit',comparison:{baseCommit:publishedPages[0],commit:publishedPages[1]}});
      expect(patch.diff).toContain('-<title>DRAFT</title>'); expect(patch.diff).toContain('+<title>V1-FIXED</title>');
      expect((await app!.app.inject(attemptUrl+'/compare?from=2&to=1')).statusCode).toBe(400);
      expect((await app!.app.inject(attemptUrl+'/3/diff')).statusCode).toBe(404);
    };
    await assertPageDiff(); await historyCheck();
    phase='stop during active work, reopen journal, resume, human gate';
    expect((await post('/api/runs/'+first+'/stop')).statusCode).toBe(200);
    expect(abortedPack).toBe(true);
    await wait(()=>expect(app!.store.eventsForRun(first).some(e=>e.type==='node.interrupted'&&e.nodeId==='pack')).toBe(true));
    await app.app.close();app=undefined;app=await boot();
    await assertPageDiff(); await historyCheck();
    const replayed = (await app.app.inject('/api/runs/'+first)).json().nodes;
    expect(replayed.find((n:{ id:string })=>n.id==='page-check')).toMatchObject({reviewVerdict:'approved',dispatch:reviewedDispatch});
    expect(replayed.find((n:{ id:string })=>n.id==='pack')).not.toHaveProperty('dispatch');
    expect(app.store.snapshot.runs[first]?.pausedAt).toBeTruthy();
    expect(app.store.snapshot.runs[first]?.nodes.pack?.interruptedAt).toBeTruthy();
    expect(app.store.snapshot.runs[first]?.nodes['page-check']?.handoff?.consumedInputs).toEqual([{ nodeId: 'page', commit: publishedPages.at(-1) }]);
    const resumeUrl='/api/runs/'+first+'/resume';
    const resumeResponses=await Promise.all([post(resumeUrl),post(resumeUrl)]);
    expect(resumeResponses.map(r=>r.statusCode)).toEqual([200,200]);
    expect(app.store.eventsForRun(first).filter(e=>e.type==='run.resumed')).toHaveLength(1);
    await wait(()=>expect(app!.store.snapshot.approvals.some(a=>a.runId===first&&a.status==='pending')).toBe(true));
    expect(app.store.snapshot.approvals.find(a=>a.runId===first&&a.status==='pending')?.nodeId).toBe('gate');expect(app.store.snapshot.runs[first]?.completedAt).toBeFalsy();
    expect(calls.filter(x=>x==='pack')).toHaveLength(2);
    expect(calls.filter(x=>x==='page')).toHaveLength(2);expect(calls.filter(x=>x==='notes')).toHaveLength(1);
    await accepted(first);await finished(first);
    const v1commit=git(repo,'rev-parse','refs/heads/run/'+first);expect(git(repo,'show',v1commit+':index.html')).toContain('V1-FIXED');
    const archive1=await app.app.inject('/api/runs/'+first+'/output');expect(archive1.statusCode).toBe(200);
    expect(zipFile(archive1.rawPayload,'index.html')).toBe('<title>V1-FIXED</title>');
    const delivered = Object.values(app.store.snapshot.runs[first]!.nodes).find(n => n.action === 'merge')!.delivery!;
    const integrityUrl = '/api/runs/' + first + '/output-integrity?revision=';
    expect((await app.app.inject(integrityUrl + delivered.revision)).json()).toMatchObject({
      status: 'matched', revision: delivered.revision, commit: v1commit, bytes: archive1.rawPayload.length, digest: delivered.archive?.digest,
    });
    expect((await app.app.inject(integrityUrl + 'old-version')).statusCode).toBe(409);
    const handoffUrl = '/api/runs/' + first + '/delivery-handoff?revision=';
    const handoff = await app.app.inject(handoffUrl + delivered.revision);
    expect(handoff.statusCode).toBe(200);
    expect(handoff.headers['content-disposition']).toContain('.json');
    expect(handoff.json()).toMatchObject({ schema: 'workflow-delivery-handoff/v1',
      version: { revision: delivered.revision, recordedArchiveSha256: delivered.archive?.digest, archiveCheckedOnExport: false },
      approvals: {pending: 0}, limits: {behaviorVerifiedByExport: false} });
    expect(handoff.body).not.toContain('fixture operator');
    expect(handoff.body).not.toContain('index.html');
    expect((await app.app.inject(handoffUrl + 'old-version')).statusCode).toBe(409);
    phase='iterate, confirm new plan, run V2';
    const child=await post('/api/runs',{iterateFrom:first,goal:'Extend the website',title:v2.title});
    expect(child.statusCode,child.body).toBe(201);const second=child.json().id;expect(second).not.toBe(first);
    expect(app.store.snapshot.runs[second]?.iteration).toMatchObject({parentRunId:first,baseCommit:v1commit,generation:2});
    await wait(()=>expect(app!.store.snapshot.runs[second]?.planDraft?.revision).toBeTruthy());
    const revision=app.store.snapshot.runs[second]!.planDraft!.revision;
    const approved=await post('/api/runs/'+second+'/plan-review/approve',{revision});expect(approved.statusCode,approved.body).toBe(200);
    await gate(second);await accepted(second);
    await wait(()=>expect(app!.store.snapshot.runs[second]?.supervisor?.awaitingConfirmation).toBe(true));
    const supervisor=app.store.snapshot.runs[second]!.supervisor!;
    expect(app.store.snapshot.runs[second]!.completedAt).toBeUndefined();
    const receipt=await post('/api/runs/'+second+'/supervisor/commands',{requestId:'final-v2',expectedGraphVersion:supervisor.graphVersion,
      command:{kind:'confirm',deliveryVersion:String(supervisor.deliveryVersion)}});
    expect(receipt.statusCode,receipt.body).toBe(200);await finished(second);
    const v2commit=git(repo,'rev-parse','refs/heads/run/'+second);
    expect(v2commit).not.toBe(v1commit);git(repo,'merge-base','--is-ancestor',v1commit,v2commit);
    expect(git(repo,'show',v2commit+':index.html')).toContain('V2');
    expect(git(repo,'show',v2commit+':notes.md')).toBe('independent evidence');
    expect(git(repo,'rev-parse','refs/heads/run/'+first)).toBe(v1commit);
    expect(git(repo,'rev-parse','HEAD')).toBe(initial);
    expect(git(repo,'status','--porcelain')).toBe('');
    const archive2=await app.app.inject('/api/runs/'+second+'/output');expect(archive2.statusCode).toBe(200);
    expect(zipFile(archive2.rawPayload,'index.html')).toBe('<title>V2</title>');
    expect(zipFile(archive2.rawPayload,'notes.md')).toBe('independent evidence');
  }catch(error){throw new Error('Phase: '+phase+'; calls='+calls.join(',')+'; reviewed='+JSON.stringify(reviewedShas)+'; facts='+JSON.stringify(Object.values(app?.store.snapshot.runs??{}).map(r=>({nodes:r.nodeOrder.map(id=>[id,r.nodes[id]?.failureReason]),plan:r.planFailure}))),{cause:error});}
  finally{await app?.app.close();vi.unstubAllEnvs();await rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
},120_000);