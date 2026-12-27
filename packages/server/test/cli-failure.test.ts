import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { AcpRunner } from '../src/runners/acp.js';
import { CodexAppServerRunner } from '../src/runners/codex.js';
import { RoutingAgentRunner } from '../src/runners/routing.js';
import { describe, expect, it, vi } from 'vitest';
import { SpawnAgentRunner } from '../src/runners.js';
import { cliFailureReason } from '../src/runners/cli-failure.js';
import { CodeBuddyPublicStream, codeBuddyCliFeatures } from '../src/runners/codebuddy.js';
import { HeadlessPublicStream } from '../src/runners/headless-public.js';
import { OpenCodePublicStream, ZCodeDocument } from '../src/runners/spawn-public.js';

vi.mock('../src/probe.js', () => ({
  resolveExecutable: () => ({ command: process.execPath, prefixArgs: [], path: process.execPath }),
}));
const secret = 'PRIVATE-SENTINEL-not-for-display';
const cbFailure = { type: 'result', subtype: 'error_during_execution', is_error: true,
  // CodeBuddy 2.189 buildErrorTerminalFields emits BOTH of these fields.
  errors: ['401 Authentication required. Please use /login '+secret],
  errors_info: [{ status: 401, category: 'auth', details: 'credentials '+secret }] };
const json = (r: unknown) => JSON.stringify(r)+'\n';
const active = { runId:'auth-test', nodeId:'reply', agentId:'workbuddy', cwd:tmpdir(),
  timeoutMs:6000, policy:'default' as const, bin:'codebuddy' };

describe('public failure reasons for local client test and live turns (offline)', () => {
  it.each([
    [{ statusCode:401 }, 'auth'],
    [{ code:'auth_expired' }, 'auth'],
    [{ type:'FatalAuthenticationError' }, 'auth'],
    [{ name:'AuthenticationError' }, 'auth'],
    [{ status:403, category:'auth', details:'authentication required' }, 'permission'],
    [{ status:429, category:'quota' }, 'limited'],
    [{ status:429, code:'insufficient_quota' }, 'quota'],
    [{ status:'402' }, 'quota'],
    [{ status:503 }, 'service'],
    [{ details:'ECONNREFUSED' }, 'network'],
    [{ data:{ code:'model_not_found' } }, 'model'],
    [{ body:{statusCode:401}, prompt:'Authentication required', stack:'401' }, undefined],
  ] as const)('uses only bounded protocol failure fields %j', (v, reason) => {
    expect(cliFailureReason(v)).toBe(reason);
  });

  it('propagates the actual 2.189-shaped terminal failure even with zero exit, split bytes and no stderr', async () => {
    const fixture = json({type:'system',subtype:'init',session_id:'s'})+json(cbFailure);
    const chunks:string[]=[];
    const script=`const v=${JSON.stringify(fixture)};process.stdout.write(v.slice(0,53));process.stdout.end(v.slice(53))`;
    const result=await new SpawnAgentRunner().run({...active,argv:['codebuddy','-e',script,'--','stream-json']},s=>chunks.push(s));
    expect(result).toMatchObject({ok:false,exitCode:0,error:expect.stringContaining('/login')});
    expect(chunks.join('')).toContain('/login');
    expect(JSON.stringify([result,chunks])).not.toContain(secret);
  });
  it.each(['CodeBuddy','Qoder'])('%s: ignore error assistant body; classify the receipt, keep each client’s login instructions', label => {
    const chunks:string[]=[];const a=new CodeBuddyPublicStream(s=>chunks.push(s),label);
    a.push(json({type:'assistant',error:'authentication_failed',message:{content:[{type:'text',text:secret}]}}));
    a.push(json({type:'assistant',message:{error:'authentication_failed',content:[{type:'text',text:secret}]}}));
    a.push(json({type:'result',is_error:true,subtype:'error_during_execution'}));
    expect(a.terminal).toMatchObject({ok:false,message:expect.stringContaining(label)});
    expect(chunks.join('')).not.toContain(secret);
    expect(chunks.join('').includes('/login')).toBe(label==='CodeBuddy');
    expect(chunks.join('')).toContain('登录');
  });
  it('a genuine successful answer mentioning auth and an old stderr login warning is not a failure', async () => {
    const script=`process.stderr.write("Authentication required. Please use /login command to sign in to your account");console.log(${JSON.stringify(JSON.stringify({type:'result',subtype:'success',result:'Explain HTTP 401 Authentication required.'}))})`;
    const result=await new SpawnAgentRunner().run({...active,argv:['codebuddy','-e',script,'--','stream-json']},()=>{});
    expect(result.ok).toBe(true);
    expect(result.output).toContain('Explain HTTP 401');
  });
  it('OpenCode takes status from APIError data, never includes response body, then fails closed on recovery frames',()=>{
    const chunks:string[]=[]; const a=new OpenCodePublicStream(s=>chunks.push(s));
    a.push(json({type:'error',error:{name:'APIError',data:{statusCode:403,message:secret,responseBody:secret}}}));
    a.push(json({type:'step_finish',part:{reason:'error'}}));
    a.push(json({type:'step_finish',part:{reason:'stop'}}));
    expect(a.terminal).toMatchObject({ok:false,message:expect.stringContaining('权限')});
    expect(chunks.join('')).not.toContain(secret);
  });
  it('Gemini stderr-like warning is advisory; a subsequent successful normal reply remains successful',()=>{
    const chunks:string[]=[];const a=new HeadlessPublicStream('gemini',s=>chunks.push(s));
    a.push(json({type:'error',severity:'warning',message:'HTTP 401 '+secret}));
    a.push(json({type:'result',status:'success'}));
    expect(a.terminal).toEqual({ok:true});expect(chunks.join('')).not.toContain(secret);
  });
  it('Gemini handles a severe advisory followed by a failed receipt without rendering its private error',()=>{
    const chunks:string[]=[];const a=new HeadlessPublicStream('gemini',s=>chunks.push(s));
    a.push(json({type:'error',severity:'error',message:'HTTP 429 '+secret}));
    a.push(json({type:'result',status:'error'}));expect(a.terminal).toMatchObject({ok:false,message:expect.stringContaining('限制')});
    expect(chunks.join('')).not.toContain(secret);
  });
  it('Qwen: suppress an assistant error body; a genuine failed result gets authentication guidance',()=>{
    const chunks:string[]=[];const a=new HeadlessPublicStream('qwen',s=>chunks.push(s));
    a.push(json({type:'assistant',error:'authentication_failed',message:{content:[{type:'text',text:secret}]}}));
    a.push(json({type:'result',is_error:true,subtype:'error_during_execution'}));
    expect(a.terminal).toMatchObject({ok:false,message:expect.stringContaining('登录')});expect(chunks.join('')).not.toContain(secret);
  });
  it('Z Code: final JSON credential failure is not reported as an empty success',()=>{
    const a=new ZCodeDocument(()=>{throw Error('must not emit private failure')});
    a.push(JSON.stringify({type:'error',error:{code:'invalid_api_key',message:secret}}));a.finish();
    expect(a.terminal).toMatchObject({ok:false,message:expect.stringContaining('登录')});
    expect(JSON.stringify(a.terminal)).not.toContain(secret);
  });
});

it('recovers after a failed local help probe and expires same-path capabilities without restarting the workbench', async()=>{
  const dir=await mkdtemp(join(tmpdir(),'wf-cli-features-')),file=join(dir,'help.txt'),calls=join(dir,'calls');
  const script='const fs=require("node:fs");fs.appendFileSync(process.argv[1],"+");const h=fs.readFileSync(process.argv[2],"utf8");if(h==="!")process.exit(1);process.stdout.write(h)';
  const args=['-e',script,'--',calls,file],stamp=Date.now(),clock=vi.spyOn(Date,'now').mockReturnValue(stamp);
  try {
    await writeFile(file,'!');expect((await codeBuddyCliFeatures(process.execPath,args,dir)).partials).toBe(false);
    await writeFile(file,'  --include-partial-messages\n  --tools <list>\n  --max-turns-old');
    const [a,b]=await Promise.all([codeBuddyCliFeatures(process.execPath,args,dir),codeBuddyCliFeatures(process.execPath,args,dir)]);
    expect(a).toEqual({partials:true,tools:true,maxTurns:false});expect(b).toEqual(a);
    await writeFile(file,'  --max-turns=8');expect(await codeBuddyCliFeatures(process.execPath,args,dir)).toEqual(a);
    clock.mockReturnValue(stamp+5*60_000+1);
    expect(await codeBuddyCliFeatures(process.execPath,args,dir)).toEqual({partials:false,tools:false,maxTurns:true});
    expect(await readFile(calls,'utf8')).toBe('+++');
  } finally {clock.mockRestore();await rm(dir,{recursive:true,force:true});}
});

it('normalizes native Codex and DeepSeek ACP authentication failures without re-sending, without scanning successful replies',async()=>{
  const nativeA=vi.spyOn(AcpRunner.prototype,'run').mockResolvedValue({ok:false,exitCode:1,output:'',error:'HTTP 401 '+secret});
  const nativeC=vi.spyOn(CodexAppServerRunner.prototype,'run').mockResolvedValue({ok:false,exitCode:1,output:'',error:'authentication_required '+secret});
  try {
    const r=new RoutingAgentRunner(id=>id==='codex'?'codex-app-server':'acp');
    for(const id of ['codex','dsh-acp']){
      const result=await r.run({...active,agentId:id,argv:[]},()=>{});
      expect(result.error).toContain('登录');expect(result.error).not.toContain(secret);
    }
    expect(nativeC).toHaveBeenCalledTimes(1);expect(nativeA).toHaveBeenCalledTimes(1);
    nativeC.mockResolvedValueOnce({ok:true,exitCode:0,output:'Explain HTTP 401'});
    expect((await r.run({...active,agentId:'codex',argv:[]},()=>{})).output).toBe('Explain HTTP 401');
  } finally {nativeA.mockRestore();nativeC.mockRestore();}
});
