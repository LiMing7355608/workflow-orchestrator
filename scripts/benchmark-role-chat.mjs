// Windows loopback benchmark using installed desktop assets and a hidden Edge profile.
// Usage: node scripts/benchmark-role-chat.mjs <absolute desktop exe> <report.json>
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';

import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, rm, realpath, writeFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const exe = resolve(process.argv[2]);
const browserExe = process.env.WORKFLOW_BENCH_BROWSER ?? join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft','Edge','Application','msedge.exe');
const resources = join(dirname(exe),'resources');

const temp = await mkdtemp(join(tmpdir(), 'workflow-ui-check-'));
const profile = join(temp, 'profile');
const data = join(temp, 'data');
const project = join(temp, 'mock-project');
await Promise.all([mkdir(profile), mkdir(data), mkdir(project)]);

const runId = 'run-role-stream';
const now = new Date().toISOString();
const providerId = 'provider-' + randomUUID();
let calls = 0;
const marks={}, requested={}, finished={};
const upstream = createServer(async (req, res) => {
  const started=Date.now();
  let raw='';
  for await (const chunk of req) raw+=chunk;
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
  const pair = [...raw.matchAll(/BENCH (\d\d) (product|engineering|review)/g)].at(-1);
  if (!pair) { res.writeHead(400).end(); return; }
  const [, code, scope] = pair;
  requested[code+' '+scope]=started;
  calls++;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  res.flushHeaders();
  await sleep(35);
  for(let i=0;i<24 && !res.destroyed;i++){
    const marker = 'P'+code+'C'+String(i).padStart(2,'0')+'X';
    if(scope==='product') marks[marker]=Date.now();
    res.write('data: '+JSON.stringify({choices:[{delta:{content:marker+' 模拟流式片段。 '},finish_reason:null}]})+'\n\n');
    await sleep(28);
  }
  await sleep(165); // let the last preview reach the display before the terminal event
  if(!res.destroyed){
    if(scope==='product') finished[code]=Date.now();
    res.end('data: [DONE]\n\n');
  }
});
const upUrl = await new Promise(ok => upstream.listen(0, '127.0.0.1', () => ok('http://127.0.0.1:' + upstream.address().port)));
await writeFile(join(data,'model-providers.json'), JSON.stringify([{
  id: providerId, label: '隔离流式 API', protocol: 'openai',
  baseUrl: upUrl + '/v1', model: 'local-stream', streaming: true,
}]));
const event = (type, fields={}) => ({type, at:now, runId, ...fields});
await writeFile(join(data,'events.jsonl'),[
  event('run.created',{run:{ id:runId, title:'角色对话传输验收', summary:'隔离测试', goal:'核对发消息与角色回执。',
    workspaceRoot: project, specVersion:'v1',stage:'execute',createdAt:now,plannerAgentId:providerId,
    implementAgentId:providerId,reviewAgentId:providerId,
    nodeOrder:[],nodes:{} }}),
  event('run.frozen'), event('run.completed'),
].map(x => JSON.stringify(x) + '\n').join(''));
const e = spawn(process.execPath, [join(resources,'server','dist','main.js')], {
  cwd: join(resources,'server'), windowsHide: true, stdio: ['ignore','pipe','pipe'],
  env: {...process.env, PORT:'0',HOST:'127.0.0.1',AGENT_WEB_DIR:join(resources,'web'),
    AGENT_DATA_DIR:data, AGENT_TARGET_DIR:project, AGENT_RUNNER:'real', AGENT_WORKSPACE:'temp'}
});
let edge, spawnError;
e.on('error', error => { spawnError = error; });
let ws; let browserServer; let desktopLog = '';
for(const fd of [e.stdout,e.stderr]) fd.setEncoding('utf8').on('data',s=>{ desktopLog = (desktopLog+s).slice(-12000); });
const until = async (op, label, timeout = 18000) => {
  const deadline = Date.now() + timeout; let err;
  do { try { const value = await op(); if(value) return value; } catch (nested) {err=nested;} await sleep(125); }
  while(Date.now() < deadline);
  throw Error(label + (err ? ': '+err.message : ''));
};
try {
  const running = await until(async () => JSON.parse(await readFile(join(data,'running.json'),'utf8')), 'desktop backend did not start');
  browserServer = running.pid;
  assert.equal(browserServer,e.pid);
  assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const base = running.url;
  edge = spawn(browserExe,['--headless=new','--disable-gpu','--no-first-run','--disable-background-timer-throttling',
    '--disable-renderer-backgrounding','--user-data-dir='+profile,'--remote-debugging-port=0',base],
    { windowsHide:true, stdio:'ignore' });
  edge.on('error', error => { spawnError = error; });
  const debug = await until(async () => {
    if(spawnError) throw spawnError;
    return (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\s+/)[0];
  }, 'headless Edge DevTools did not start');
  assert.match(debug, /^\d+$/);
  const tabs = await until(async () => (await (await fetch('http://127.0.0.1:'+debug+'/json/list')).json()).find(x=>x.type==='page'&&x.url.startsWith(base)), 'window did not open');
  ws = new WebSocket(tabs.webSocketDebuggerUrl);
  await new Promise((ok, bad) => {ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',bad,{once:true});});
  let id=0; const tasks=new Map(); const errors=[];
  ws.addEventListener('message',event=>{const msg=JSON.parse(event.data);if(msg.id&&tasks.has(msg.id)){const pair=tasks.get(msg.id);tasks.delete(msg.id);msg.error?pair[1](Error(msg.error.message)):pair[0](msg.result);} if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.text);});
  const cdp=(method,params={})=>new Promise((ok,bad)=>{const n=++id;tasks.set(n,[ok,bad]);ws.send(JSON.stringify({id:n,method,params}));});
  await cdp('Runtime.enable'); await cdp('Page.enable');
  const evaluate=async(expression)=>{const x=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(x.exceptionDetails)throw Error(x.exceptionDetails.exception?.description??x.exceptionDetails.text);return x.result.value;};
  const click=async(selector)=>await evaluate('(()=>{const x=document.querySelector('+JSON.stringify(selector)+');if(!x)return false;x.click();return true;})()');
  const has=(selector)=>evaluate('Boolean(document.querySelector('+JSON.stringify(selector)+'))');
  const hasText=(str)=>evaluate('document.body.innerText.includes('+JSON.stringify(str)+')');
  const viewport=async(width,height=910)=>cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const msg=(scope)=>fetch(base+'/api/runs/'+runId+'/roles/'+scope+'/messages').then(r=>r.json());
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: '(' + (() => {
    const record = { sse: {}, dom: {}, paint: {}, final: {}, commits: 0, gets: {} };
    window.roleBench = record;
    const epoch = () => performance.timeOrigin + performance.now();
    const markers = (s) => s.match(/P\d{2}C\d{2}X/g) ?? [];
    const NativeEvents = window.EventSource;
    window.EventSource = class extends NativeEvents {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', e => {
          const p = JSON.parse(e.data).rolePreview;
          if (p?.scope === 'product') for (const key of markers(p.text)) record.sse[key] ??= epoch();
        });
      }
    };
    const nativeFetch = window.fetch;
    window.fetch = function(input, init) {
      const url = String(input);
      if ((init?.method ?? 'GET') === 'GET' && /\/api\/(agents\/activity|runs\/[^/]+\/roles\/[^/]+\/messages)/.test(url))
        record.gets[url] = (record.gets[url] ?? 0) + 1;
      return nativeFetch.call(this, input, init);
    };
    let last = '';
    new MutationObserver(() => {
      const reply = Array.from(document.querySelectorAll('article[data-speaker=agent]:not([data-role-preview]):not([data-role-recovered])')).at(-1);
      const finalKey = reply && markers(reply.textContent).at(-1);
      if (finalKey && finalKey.endsWith('C23X')) record.final[finalKey] ??= epoch();
      const el = document.querySelector('[data-role-preview]');
      if (!el || el.textContent === last) return;
      last = el.textContent;
      record.commits++;
      const now = epoch();
      const fresh = markers(last).filter(k => record.dom[k] === undefined);
      for (const key of fresh) record.dom[key] = now;
      if (fresh.length) requestAnimationFrame(() => requestAnimationFrame(() => {
        for (const key of fresh) record.paint[key] ??= epoch();
      }));
    }).observe(document, { childList: true, subtree: true, characterData: true });
  }).toString() + ')()' });
  await viewport(1440,970);
  await cdp('Page.navigate',{url:base+'/runs/'+runId+'?view=monitor'});
  await until(()=>has('.run-view-dialogue'),'dialog button missing');
  await sleep(650);
  await click('.run-view-dialogue');
  await until(()=>has('[data-flow-dialogue]'),'dialog did not open');
  if (!await has('[data-flow-dialogue-role="product"]')) {
    throw new Error('此基准仅适用于历史角色直聊版本；新版本使用 verify-desktop-design.mjs <exe> pm-dialogue。');
  }
  await click('[data-flow-dialogue-role="product"]');
  await until(()=>has('textarea[aria-label="给产品经理的消息"]'),'role chat missing');
  await sleep(250);

  const log = join(data,runId,'events.jsonl');
  const landed = {};
  let observedEvents = 0;
  const monitor = setInterval(async () => {
    if (reading) return;
    reading = true;
    try {
      const content = await readFile(log, 'utf8');
      const lines = content.split('\n').slice(0,-1);
      const now = Date.now();
      while (observedEvents < lines.length) {
        let ev;
        try { ev = JSON.parse(lines[observedEvents++]); } catch { continue; }
        if (ev.type === 'role.preview' && ev.scope === 'product')
          for (const key of ev.text.match(/P\d{2}C\d{2}X/g) ?? []) landed[key] = { start: Date.parse(ev.at), observed: now };
      }
    } catch (e) { if (e.code !== 'ENOENT') probeError = e; }
    finally { reading = false; }
  }, 8);
  let reading = false, probeError;
  const metrics = { solo: [], concurrent: [] };
  const pctl = (values, p) => {
    const v = values.filter(Number.isFinite).sort((a,b)=>a-b);
    return v.length ? Math.round(v[Math.ceil(p*v.length)-1]) : null;
  };
  try {
    for (let turn=0; turn<10; turn++) {
      const runCode = String(turn).padStart(2,'0');
      const scopes = turn%2===0 ? ['product'] : ['engineering','review','product'];
      const label = scopes.length===1 ? 'solo' : 'concurrent';
      const requests = scopes.map(scope => ({
        scope, text:'BENCH '+runCode+' '+scope, requestId:randomUUID(), expectedAgentId:providerId
      }));
      const old = await evaluate('({...window.roleBench, dom:{},sse:{},paint:{}})');
      const started = Date.now();
      const receipts = await Promise.all(requests.map(async ({scope,...body}) => {
        const res = await fetch(base+'/api/runs/'+runId+'/roles/'+scope+'/messages',{
          method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)
        });
        assert.equal(res.status,202,await res.clone().text());
        return { scope, at: Date.now(), ...await res.json() };
      }));
      await until(async()=> (await Promise.all(scopes.map(msg))).every(r=>!r.pending),'bench turn '+turn+' never settled');
      await until(()=>evaluate('Boolean(window.roleBench.paint["P'+runCode+'C00X"] && window.roleBench.final["P'+runCode+'C23X"])'),'missing preview or final timestamp');
      const times = await evaluate('window.roleBench');
      if (probeError) throw probeError;
      const rows = [];
      for (let i=0;i<24;i++) {
        const marker = 'P'+runCode+'C'+String(i).padStart(2,'0')+'X';
        const emitted = marks[marker];
        const point = landed[marker];
        if (!emitted || !point || !times.sse[marker] || !times.paint[marker]) continue;
        rows.push({ n:i, modelToPaint:times.paint[marker]-emitted, modelToWriteStart:point.start-emitted,
          journalProbe:point.observed-point.start, sseToDom:times.dom[marker]-times.sse[marker],
          sseToPaint:times.paint[marker]-times.sse[marker] });
      }
      const gets = Object.values(times.gets).reduce((s,x)=>s+x,0) - Object.values(old.gets).reduce((s,x)=>s+x,0);
      const first = rows.find(r=>r.n===0);
      assert(first, 'missing durable first chunk sample for round ' + turn);
      assert(rows.length>=22, 'insufficient observed samples: '+rows.length);
      const productReceipt=receipts.find(r=>r.scope==='product');
      metrics[label].push({ round:turn, receiptMs:productReceipt.at-started,
        mockFirstMs:marks['P'+runCode+'C00X']-requested[runCode+' product'],
        finalDom:times.final['P'+runCode+'C23X']-finished[runCode], rows, commits:times.commits-old.commits, gets });
    }
  } finally { clearInterval(monitor); }
  assert.equal(calls,20,'unexpected duplicate model dispatches');
  assert.equal(errors.length,0,JSON.stringify(errors));
  const summary = Object.fromEntries(Object.entries(metrics).map(([k,runs]) => {
    const rows=runs.flatMap(x=>x.rows);
    const distribution=(values)=>({p50:pctl(values,.5),p95:pctl(values,.95)});
    return [k,{ turns:runs.length,chunks:rows.length,receipt:distribution(runs.map(r=>r.receiptMs)),
      fakeProviderFirst:distribution(runs.map(r=>r.mockFirstMs)), finalDom:distribution(runs.map(r=>r.finalDom)),
      firstPaint:distribution(rows.filter(r=>r.n===0).map(r=>r.modelToPaint)),
      nextPaint:distribution(rows.filter(r=>r.n>0).map(r=>r.modelToPaint)),
      nextModelToJournal:distribution(rows.filter(r=>r.n>0).map(r=>r.modelToWriteStart)),
      journalProbe:distribution(rows.map(r=>r.journalProbe)), sseToDom:distribution(rows.map(r=>r.sseToDom)),
      sseToPaint:distribution(rows.map(r=>r.sseToPaint)), commits:runs.map(r=>r.commits), gets:runs.map(r=>r.gets) }];
  }));
  await writeFile(process.argv[3],JSON.stringify({summary,metrics},null,2));
  console.log(JSON.stringify(summary));
} catch(failure) {
  if (desktopLog) console.error(desktopLog);
  console.error('Fixture calls:',calls,'/ desktop child exit:',e.exitCode);
  throw failure;
} finally {
  upstream.closeAllConnections(); upstream.close();
  ws?.close();
  if (edge?.exitCode === null) edge.kill();
  if(e.exitCode===null)e.kill();

  await sleep(550);
  const abs = await realpath(temp), baseTemp = await realpath(tmpdir());
  if(dirname(abs).toLowerCase()===baseTemp.toLowerCase() && /^workflow-ui-check-[a-z\d]+$/i.test(abs.slice(baseTemp.length+1))) await rm(abs,{recursive:true,force:true,maxRetries:4,retryDelay:200}).catch(()=>{});
}
