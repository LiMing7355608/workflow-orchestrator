import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { createAgentEventRelay, createParser, freezeNodeHandoff } from '@orchestrator/core';

/** Opt-in: uses a local Chromium browser and the already built production web assets. */
it.skipIf(!process.env.WORKFLOW_TEST_CHROMIUM)('browser applies the running output without refetching the run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-live-browser-'));
  vi.stubEnv('AGENT_DATA_DIR', root);
  vi.stubEnv('AGENT_ARTIFACT_DIR', join(root, 'artifacts'));
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  const webRoot = resolve(process.env.WORKFLOW_TEST_WEB_ROOT || resolve(process.cwd(), '../web/dist'));
  const { app, store } = await buildApp({ logPath: join(root, 'events.jsonl'), logger: false, catalog: [], webRoot });
  let browser: ReturnType<typeof spawn> | undefined;
  let socket: WebSocket | undefined;
  try {
    const runId = 'run-live-browser';
    const at = new Date().toISOString();
    await store.emit({ type: 'run.created', at, runId, run: {
      id: runId, title: 'Live streaming check', summary: '', goal: 'Isolated harmless fixture', workspaceRoot: root,
      specVersion: 'v1', stage: 'execute', artifactGate: 'nonempty-files-v1', createdAt: at, nodeOrder: ['sample', 'overlap'],
      modelGrants: { implement: ['medium','high'].map(reasoning => ({ agentId: 'codex', model: 'test-model', reasoning })),
        review: [{ agentId: 'codex', model: 'review-model' }] },
      nodes: { sample: { id: 'sample', title: 'Sample task', description: '', type: 'implement', dependsOn: [],
        agentId: 'codex', modelSlot: 'I1', attempts: 0, maxAttempts: 1, files: ['doc.md'], deliverables: [{ path: 'doc.md' }] },
        overlap: { id: 'overlap', title: 'Overlapping task', description: '', type: 'implement', dependsOn: [],
          agentId: 'codex', modelSlot: 'I2', attempts: 0, maxAttempts: 1, files: ['DOC.md'] } },
    } });
    let activeCall = true;
    const previewId = 'run-atlas-preview';
    const demoAgents = ['codex','claude','opencode','workbuddy'];
    const demoNames = ['交付规则与边界','核心实现与单元检查','整理接入文档','复核交付清单'];
    const ago = (seconds:number) => new Date(Date.now() - seconds * 1000).toISOString();
    app.addHook('onRequest', async (request, reply) => {
      if (request.url === '/api/runs/' + runId + '/blackboard') return reply.send({
        entries: Array.from({length: 5}, (_, index) => ({
          id: 'fixture-report-' + index, source: 'agent', author: 'Review', at,
          text: ('检查项 ' + index + '：报告正文不会撑高拓扑。\n\n').repeat(24),
        })),
      });
      const activity = request.url.split('&')[0];
      if (activity === '/api/agents/activity?runId=' + previewId) return reply.send({mode:'mock',intervals:
        demoAgents.map((agentId,i)=>({id:'preview-'+i,runId:previewId,runTitle:'设备借用审批',agentId,
          agentLabel:['Codex','Claude Code','OpenCode','WorkBuddy'][i],nodeId:'task-'+i,title:demoNames[i],
          description:'展示用隔离回归样例',role:i===3?'review':'implement',startedAt:ago(34-i*7),
          status:i===1?'running':i===2?'failed':'completed',...(i===1?{}:{finishedAt:ago(25-i*7)})}))});
      if (activity !== '/api/agents/activity?runId=' + runId) return;
      return reply.send({ mode:'mock', intervals:[{
        id:'demo-call', model:'test-model', reasoning:{level:'medium',label:'中',mode:'fixed'}, runId, runTitle:'Live streaming check', nodeId:'sample', role:'implement',
        title:'Sample task', description:'Isolated fixture', startedAt:at, agentId:'codex', agentLabel:'Codex',
        status:activeCall?'running':'completed', ...(activeCall?{}:{finishedAt:new Date().toISOString()}),
      }] });
    });
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const profile = join(root, 'browser');
    const route = base + '/runs/' + runId + '?view=monitor';
    browser = spawn(process.env.WORKFLOW_TEST_CHROMIUM!, ['--headless=new', '--disable-gpu',
      '--disable-background-timer-throttling','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost', '--remote-debugging-port=0', '--no-first-run',
      '--user-data-dir=' + profile, route], { windowsHide: true, stdio: 'ignore' });
    const until = async <T>(fn: () => Promise<T>, timeout = 8000): Promise<NonNullable<T>> => {
      const expires = Date.now() + timeout;
      let issue: unknown;
      while (Date.now() < expires) {
        try { const next = await fn(); if (next) return next as NonNullable<T>; } catch (error) { issue = error; }
        await sleep(25);
      }
      throw new Error('Browser fixture did not become ready: ' + String(issue ?? 'timed out'));
    };
    const port = await until(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\s+/)[0]);
    const tab = await until(async () => (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json() as { url: string; webSocketDebuggerUrl: string }[])
      .find((t: { url: string; webSocketDebuggerUrl?: string }) => t.url === route && t.webSocketDebuggerUrl));
    const ws = (socket = new WebSocket(tab.webSocketDebuggerUrl));
    await new Promise<void>((res, rej) => {
      ws.addEventListener('open', () => res(), { once: true });
      ws.addEventListener('error', rej, { once: true });
    });
    let id = 0;
    const cdp = <T>(method: string, params: object): Promise<T> => new Promise((res, rej) => {
      const current = ++id;
      const listener = (e: MessageEvent) => {
        const m = JSON.parse(e.data);
        if (m.id !== current) return;
        ws.removeEventListener('message', listener);
        m.error || m.result.exceptionDetails ? rej(new Error(JSON.stringify(m.error ?? m.result.exceptionDetails))) : res(m.result);
      };
      ws.addEventListener('message', listener);
      ws.send(JSON.stringify({ id: current, method, params }));
    });
    const evaluate = async <T>(expression: string): Promise<T> => (await cdp<{ result: { value: T } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
    const openLedger = async () => {
      await until(() => evaluate<boolean>(`!!document.querySelector('.monitor-topology[data-density=detail]')`));
      await evaluate(`document.querySelector('.monitor-history').open=true;`);
      await until(() => evaluate<boolean>(`!!document.querySelector('.monitor-topology[data-density=detail] [data-agent-fleet]')`));
    };
    await until(() => evaluate<boolean>('!!document.querySelector(".monitor-timeline")'));
    await cdp('Emulation.setDeviceMetricsOverride',{width:1536,height:940,deviceScaleFactor:1,mobile:false});
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    await evaluate(`localStorage.setItem('workflow-monitor-appearance','night')`);
    await cdp('Page.reload',{});await openLedger();
    await until(() => evaluate<boolean>(`!!document.querySelector('.monitor-atlas[data-monitor-skin=light]')`));
    expect(await evaluate<string>(`getComputedStyle(document.querySelector('.monitor-atlas')).backgroundColor`)).toBe('rgb(255, 255, 255)');
    expect(await evaluate<boolean>(`[...document.querySelectorAll('.monitor-files,.monitor-report-list')]
      .every(el=>getComputedStyle(el).overflowY==='visible')`)).toBe(true);
    expect(await evaluate<string>(`getComputedStyle(document.querySelector('[data-agent-fleet]')).overflowY`)).toBe('auto');
    expect(await evaluate<string>(`getComputedStyle(document.querySelector('[data-task-chain]')).overflowY`)).toBe('auto');
    await until(() => evaluate<boolean>(`document.querySelectorAll('.monitor-agent-card').length === 2 &&
      document.querySelectorAll('.monitor-lane-label').length === 2 &&
      [...document.querySelectorAll('.monitor-agent-card')].every(el => el.textContent.includes('test-model'))`));
    await until(() => evaluate<boolean>(`(() => { const el=document.querySelector('.monitor-chart-scroll');
      return !!el && getComputedStyle(el).overflowY==='hidden' && el.scrollWidth<=el.clientWidth+1; })()`));
    await until(() => evaluate<boolean>(`(() => {
      const map = document.querySelector('.monitor-topology'); const center = map?.querySelector('.monitor-center');
      if (!center || !map) return false;
      const box = map.getBoundingClientRect(); const mid = center.getBoundingClientRect();
      return Math.abs((mid.left + mid.right) / 2 - (box.left + box.right) / 2) < 3
        && !map.querySelector('.monitor-report-list, .monitor-files');
    })()`));
    const glass = '.monitor-glass-delivery';
    expect(await evaluate<boolean>(`(() => {
      const card = document.querySelector('${glass}');
      const frame = getComputedStyle(card);
      return parseFloat(frame.borderTopLeftRadius) >= 12 && parseFloat(frame.borderTopWidth) > 0 &&
        !!card.querySelector('[data-flow-end="files"]') && !!card.querySelector('[data-flow-end="reports"]') &&
        getComputedStyle(card, '::before').backdropFilter.includes('blur(');
    })()`)).toBe(true);
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]});
    expect(await evaluate<string>(`getComputedStyle(document.querySelector('${glass}'), '::before').display`)).toBe('none');
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'none'},{name:'prefers-reduced-motion',value:'no-preference'}]});
    console.log('DELIVERY_GLASS_OK rounded glass card, connector anchors, and forced-color fallback');
    const boardHeight = await evaluate<number>(`document.querySelector('.monitor-topology').offsetHeight`);
    await evaluate(`document.querySelector('[data-delivery-port="reports"]').click()`);
    await until(() => evaluate<boolean>(`document.querySelectorAll('.monitor-delivery-detail .monitor-report').length === 5`));
    await evaluate(`document.querySelector('.monitor-delivery-detail .monitor-report summary').click()`);
    expect(await evaluate<boolean>(`document.querySelector('.monitor-delivery-detail').offsetHeight >
      document.querySelector('.monitor-topology').offsetHeight`)).toBe(true);
    expect(await evaluate<number>(`document.querySelector('.monitor-topology').offsetHeight`)).toBe(boardHeight);
    await evaluate(`document.querySelector('.monitor-detail-close').click()`);
    expect(await evaluate<boolean>(`document.querySelector('.monitor-delivery-detail').hidden &&
      document.activeElement.dataset.deliveryPort === 'reports'`)).toBe(true);
    console.log('ATLAS_COMPACT_DETAILS_OK long reports, centered map, and focus return');
    // Focus on an outlet filters the quiet map to that delivery. Leave it before checking live tasks.
    await evaluate('document.activeElement.blur()');
    await store.emit({ type: 'node.started', at, runId, nodeId: 'sample',
      handoff: freezeNodeHandoff({ files: ['doc.md'], deliverables: [{ path: 'doc.md' }], acceptance: ['VERIFY_CASE_MARKER'] }, []) });
    const tracer=`document.querySelector('[data-link="task:sample"] .monitor-link-tracer')`;
    await until(() => evaluate<boolean>(`!!${tracer} && getComputedStyle(${tracer}).animationName === 'monitor-route-signal'`));
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    expect(await evaluate<string>(`getComputedStyle(${tracer}).display`)).toBe('none');
    await cdp('Emulation.setDeviceMetricsOverride',{width:710,height:900,deviceScaleFactor:1,mobile:false});
    await until(() => evaluate<boolean>(`(() => {
      const board = document.querySelector('.monitor-topology'); const a=board.querySelector('.monitor-agents').getBoundingClientRect();
      const b=board.querySelector('.monitor-center').getBoundingClientRect();
      return b.top >= a.bottom && document.documentElement.scrollWidth <= innerWidth+2;
    })()`));
    await cdp('Emulation.setDeviceMetricsOverride',{width:1536,height:940,deviceScaleFactor:1,mobile:false});
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    console.log('COLLABORATION_ATLAS_OK consistent light theme, independent task chains, true activity and reduced motion');
    await until(() => evaluate<boolean>(`(() => {
      const button=document.querySelector('.monitor-agent-card:has([data-flow-row="task:sample"]) .monitor-agent-top');
      if(!button)return false;
      button.click(); return true;
    })()`));
    await until(() => evaluate<boolean>(`!!document.querySelector('[data-member-chat] [data-member-channel]') &&
      !document.querySelector('[data-member-chat] textarea') && document.querySelector('[data-member-chat]').innerText.includes('Codex')`));
    // The redesigned platform sends edits to the PM, never directly to implementers or reviewers.
    await evaluate(`document.querySelector('[data-member-chat] [data-discuss-with-pm]').click()`);
    await until(() => evaluate<boolean>(`!!document.querySelector('[data-flow-dialogue-identity="control"]') && !document.querySelector('[data-member-chat]')`));
    expect(await evaluate<number>(`document.querySelectorAll('[data-workflow-role]').length`)).toBe(0);
    await evaluate(`document.querySelector('[aria-label="关闭编排器对话"]').click()`);
    await until(() => evaluate<boolean>(`!document.querySelector('[data-flow-dialogue]')`));
    const openRoles = () => evaluate(`document.querySelector('button[aria-label="PM 对话"]').click()`);
    await openRoles();
    await until(() => evaluate<boolean>(`!!document.querySelector('[data-flow-dialogue-identity="control"]')`));
    await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until(() => evaluate<boolean>(`!document.querySelector('[data-flow-dialogue]')`));
    console.log('MEMBER_AND_PM_ENTRY_OK read-only member record, exact-member handoff, sole PM composer and Escape');
    expect(await evaluate<boolean>(`!!document.querySelector('section[aria-label="实时公开输出"]')`)).toBe(false);
    await until(() => evaluate<boolean>(`(() => {
      const item = document.querySelector('.monitor-task[data-flow-row="task:sample"]');
      if (!item) return false;
      item.click();
      return true;
    })()`));
    await until(() => evaluate<boolean>(`!!document.querySelector('[data-handoff="recorded"]')`));
    const section = (label: string) => until(() => evaluate<boolean>(`(() => {
      const button = [...document.querySelectorAll('nav[aria-label="节点详情分区"] button')]
        .find(el => el.textContent === "${label}");
      if (!button) return false;
      button.click();
      return button.getAttribute('aria-pressed') === 'true';
    })()`));
    await section('执行记录');
    await sleep(450);
    const snapshots = 'performance.getEntriesByType("resource").filter(e => new URL(e.name).pathname === "/api/runs/' + runId + '").length';
    const before = await evaluate<number>(snapshots);
    await evaluate(`(() => { window.seen = {}; new MutationObserver(() => {
      const text = document.body.textContent || '';
      for (const token of (text.match(/STREAMPING[0-9][0-9]X/g) || []))
        window.seen[token] ??= Date.now();
    }).observe(document.body, { childList: true, subtree: true, characterData: true }); return true; })()`);
    const relay = createAgentEventRelay({ emit: (event) => store.emit(event), now: () => new Date().toISOString() },
      { runId, nodeId: 'sample', agentId: 'codex' });
    const parser = createParser('codex-json');
    const times: number[] = [];
    for (let i = 0; i < 20; ++i) {
      const token = 'STREAMPING' + String(i).padStart(2, '0') + 'X';
      const start = Date.now();
      const chunk = ' ' + token + ' ';
      const record = i === 4 ? { type: 'orchestrator.public_summary', text: chunk } :
        { type: 'item.updated', item: { type: 'agent_message', text: chunk } };
      relay.forward(parser.push(JSON.stringify(record) + '\n'));
      const shown = await until(() => evaluate<number>('window.seen[' + JSON.stringify(token) + ']'));
      times.push(shown - start);
    }
    await relay.flush();
    const after = await evaluate<number>(snapshots);
    expect(after).toBe(before);
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(0.95 * times.length) - 1]!;
    console.log('LIVE_EVENT_TO_DOM', { samples: times.length, p95, maximum: sorted.at(-1), extraRunSnapshots: after - before });
    expect(p95).toBeLessThanOrEqual(200);
    expect(await evaluate<boolean>('!!document.querySelector(".monitor-task-rail-item[data-task-state=running] .monitor-task[data-state=running]")')).toBe(true);
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await evaluate(`document.querySelector('[data-handoff="recorded"] > summary').click()`);
    expect(await evaluate<boolean>(`document.querySelector('[data-handoff="recorded"]').innerText.includes('VERIFY_CASE_MARKER')`)).toBe(true);
    expect(await evaluate<boolean>(`document.querySelector('.monitor-task[data-flow-row="task:overlap"]').textContent.includes('等待写入范围')`)).toBe(true);
    const arc = (state: string) => `document.querySelector('[data-run-activity="${state}"]')`;
    const animation = (state: string) => `(() => { const icon=${arc(state)}; return icon ? getComputedStyle(icon).animationName : ""; })()`;
    await until(() => evaluate<boolean>(animation('active') + ' === "node-runtime-orbit"'));
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    expect(await evaluate<string>(animation('active'))).toBe('none');
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    relay.processStatus('cli_quiet');
    await relay.flush();
    await until(() => evaluate<boolean>(animation('awaiting-receipt') + ' === "none"'));
    const panelLabel = (label: string) => `document.querySelector('[aria-label="关闭节点详情"]').closest('header').innerText.includes(${JSON.stringify(label)})`;
    expect(await evaluate<boolean>(panelLabel('等待结束回执'))).toBe(true);
    const quietFacts = (await app.inject('/api/runs/' + runId + '/events')).json() as { processPhase?: string }[];
    expect(quietFacts.some(event => event.processPhase === 'cli_quiet')).toBe(true);
    relay.processStatus('cli_active');
    await relay.flush();
    await until(() => evaluate<boolean>(animation('active') + ' === "node-runtime-orbit"'));
    relay.forward([{kind:'result',text:'客户端最终回执'}]);
    await relay.flush();
    await until(() => evaluate<boolean>(panelLabel('等待节点结算')));
    const checkedAt = new Date().toISOString();
    const commit = 'a'.repeat(40);
    const revision = 'da66434a-30f2-4bdc-8b3d-d6931506971e';
    await store.emit({ type: 'node.completed', at: checkedAt, runId, nodeId: 'sample', publishedCommit: commit,
      delivery: { revision, fileCount: 1, files: [{ path: 'doc.md', bytes: 100 }], removed: [] },
      verification: { rule: 'nonempty-files-v1', status: 'passed', at: checkedAt, commit, revision,
        checks: [{ path: 'doc.md', bytes: 100, status: 'passed', reason: '已保存的文件非空。' }] } });
    activeCall=false;
    store.bus.publish({ type:'agent.activity', runId, at: new Date().toISOString() });
    await until(() => evaluate<boolean>('!' + tracer));
    await until(() => evaluate<boolean>('!' + arc('active')));
    await until(() => evaluate<boolean>(panelLabel('已完成')));
    await section('交付证据');
    await until(() => evaluate<boolean>('!!document.querySelector(\'[data-artifact-verification="passed"]\')'));
    console.log('NODE_ACTIVITY_VISUAL_OK normal motion, reduced motion, quiet, resumed and completed');
    await store.emit({ type:'node.failed', at: checkedAt, runId, nodeId: 'overlap', reason: '金额不符合规则',
      verification: { rule:'nonempty-files-v1', status:'failed', at: checkedAt, commit:'b'.repeat(40), revision,
        checks:[{path:'receipt.json',status:'failed',field:'total',expected:80,actual:20,reason:'金额不符合已确认规则'}] } });
    await until(() => evaluate<boolean>(`(() => {
      const item = document.querySelector('.monitor-task[data-flow-row="task:overlap"]');
      if (!item) return false;
      item.click();
      return true;
    })()`));
    await section('交付证据');
    await until(() => evaluate<boolean>(`(() => {
      const card = document.querySelector('[data-artifact-verification="failed"]');
      return !!card && card.innerText.includes('期望') && card.innerText.includes('实际') &&
        card.innerText.includes('80') && card.innerText.includes('20');
    })()`));
    await until(() => evaluate<boolean>(`!!document.querySelector('.monitor-evidence [data-tone="passed"]') &&
      !!document.querySelector('.monitor-evidence [data-tone="issue"]')`));
    console.log('NODE_VERIFICATION_EVIDENCE_OK independently labelled success and a visible failure reason');
    await store.emit({ type: 'orchestrator.message', at: new Date().toISOString(), runId, role: 'orchestrator',
      text: JSON.stringify({ summary: '流程可以继续，但上线前有一项修订',
        findings: [{ severity: 'required', text: '把浏览器联调地址写进规范', nodeIds: ['sample'] },
          { severity: 'suggestion', text: '为验收增加错误反馈示例', nodeIds: ['overlap'] }] }) });
    await evaluate(`document.querySelector('[aria-label="关闭节点详情"]').click()`);
    await openRoles();
    await until(() => evaluate<boolean>(`[...document.querySelectorAll('[role=dialog]')].some(el =>
      el.innerText.includes('流程可以继续，但上线前有一项修订') && el.innerText.includes('把浏览器联调地址写进规范') &&
      el.innerText.includes('为验收增加错误反馈示例') && el.innerText.includes('Sample task') && !el.innerText.includes('"nodeIds"'))`));
    console.log('CLIENT_REVIEW_CARD_OK scoped findings, next steps and no JSON keys');

    // Long histories stay in a four-row native scroll area; folding does not drop any task.
    const compactId = 'run-compact-agent-rail';
    const compactTasks = Array.from({length: 10}, (_, index) => ({
      id: 'compact-' + index, title: '集群任务 ' + (index + 1), description: '',
      agentId: index === 9 ? 'opencode' : 'codex', type: 'implement' as const,
      dependsOn: [], attempts: 0, maxAttempts: 1, files: [],
    }));
    await store.emit({type:'run.created', at, runId:compactId, run:{
      id:compactId, title:'四行任务窗', goal:'隔离验收', summary:'', workspaceRoot:root,
      specVersion:'v1', stage:'execute', createdAt:at,
      nodeOrder:compactTasks.map(task=>task.id), nodes:Object.fromEntries(compactTasks.map(task=>[task.id,task])),
    }});
    const firstJobs = '.monitor-agent-jobs:has([data-flow-row="task:compact-8"])';
    await cdp('Page.navigate',{url:base+'/runs/'+compactId+'?view=monitor'});await openLedger();
    await until(() => evaluate<boolean>(`!!document.querySelector(${JSON.stringify(firstJobs)})`));
    for (const width of [1536, 710]) {
      await cdp('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
      await until(() => evaluate<boolean>(`(() => {
        const list = document.querySelector(${JSON.stringify(firstJobs)});
        if(innerWidth!==${width})return false;
        return list.children.length===9 && list.scrollHeight>list.clientHeight &&
          Math.abs(list.clientHeight-4*list.firstElementChild.getBoundingClientRect().height)<=1 &&
          document.documentElement.scrollWidth<=innerWidth+2;
      })()`));
    }
    await evaluate(`document.querySelector(${JSON.stringify(firstJobs)}).closest('details').querySelector('summary').click()`);
    await until(() => evaluate<boolean>(`!document.querySelector(${JSON.stringify(firstJobs)}).closest('details').open`));
    expect(await evaluate<boolean>(`!!document.querySelector('.monitor-task[data-flow-row="task:compact-8"]')`)).toBe(true);
    await evaluate(`(() => {const b=document.querySelector('.monitor-agent-fold-all');if(!b.textContent.includes('展开'))b.click();})()`);
    await until(() => evaluate<boolean>(`!document.querySelector('.monitor-agent-disclosure[open]') && document.querySelectorAll('.monitor-agent-card').length===2`));
    await evaluate(`document.querySelector('.monitor-agent-fold-all').click()`);
    await until(() => evaluate<boolean>(`document.querySelectorAll('.monitor-agent-disclosure[open]').length===2`));
    await store.emit({type:'node.started',at:ago(1),runId:compactId,nodeId:'compact-8'});
    await until(() => evaluate<boolean>(`(() => {
      const list=document.querySelector(${JSON.stringify(firstJobs)});
      const active=list.querySelector('[aria-current=step]');
      return active?.dataset.flowRow==='task:compact-8' && list.scrollTop>0 &&
        active.getBoundingClientRect().bottom<=list.getBoundingClientRect().bottom+1;
    })()`));
    await evaluate(`document.querySelector(${JSON.stringify(firstJobs)}).querySelector('[data-flow-row="task:compact-8"]').click()`);
    await until(() => evaluate<boolean>(`!!document.querySelector('[aria-label="关闭节点详情"]')`));
    console.log('AGENT_COMPACT_LIST_OK four rows, fold/reopen, active task follow, and details');


    const fleetId='run-tall-agent-fleet';
    const fleetTasks = Array.from({length: 12}, (_, index) => ({
      id:'fleet-'+index, agentId:'member-'+String(index).padStart(2,'0'), title:'成员任务 '+index,
      description:'', type:'implement' as const, dependsOn:[], attempts:0, maxAttempts:1, files:[],
    }));
    await store.emit({type:'run.created',at,runId:fleetId,run:{
      id:fleetId,title:'集群密集验证',goal:'隔离回归',summary:'',workspaceRoot:root,
      specVersion:'v1',stage:'execute',createdAt:at,
      nodeOrder:fleetTasks.map(task=>task.id),nodes:Object.fromEntries(fleetTasks.map(task=>[task.id,task])),
    }});
    await cdp('Emulation.setDeviceMetricsOverride',{width:1360,height:820,deviceScaleFactor:1,mobile:false});
    await store.emit({type:'node.started',at:ago(1),runId:fleetId,nodeId:'fleet-11'});
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    await cdp('Page.enable',{});
    const scrollTrace = await cdp<{identifier: string}>('Page.addScriptToEvaluateOnNewDocument',{source:`(() => {
      const scroll = Element.prototype.scrollTo;
      window.fleetScrollTrace = [];
      Element.prototype.scrollTo = function(...args) {
        if (this.hasAttribute('data-agent-fleet') && args[0]?.behavior) window.fleetScrollTrace.push(args[0].behavior);
        return scroll.apply(this,args);
      };
    })()`});
    await cdp('Page.navigate',{url:base+'/runs/'+fleetId+'?view=monitor'});await openLedger();
    await until(() => evaluate<boolean>(`(() => {
      const fleet=document.querySelector('[data-agent-fleet]');
      return fleet?.querySelectorAll('.monitor-agent-card').length===12 && fleet.scrollHeight>fleet.clientHeight;
    })()`));
    await until(() => evaluate<boolean>(`(() => {
      const fleet=document.querySelector('[data-agent-fleet]');
      const row=fleet.querySelector('[aria-current=step]');
      const card=row?.closest('.monitor-agent-card');
      return row?.dataset.flowRow==='task:fleet-11' && fleet.scrollTop>0 &&
        card?.querySelector('.monitor-agent-top')?.getBoundingClientRect().top>=fleet.getBoundingClientRect().top-2 &&
        row.getBoundingClientRect().bottom<=fleet.getBoundingClientRect().bottom+2;
    })()`));
    await evaluate(`(() => {
      const fleet=document.querySelector('[data-agent-fleet]');
      fleet.dispatchEvent(new WheelEvent('wheel',{deltaY:-300,bubbles:true}));
      fleet.scrollTop=0;
    })()`);
    await until(() => evaluate<boolean>(`document.querySelector('.monitor-follow-task')?.getAttribute('aria-pressed')==='false' &&
      document.querySelector('[data-agent-fleet]').scrollTop===0`));
    expect(await evaluate<boolean>(`window.fleetScrollTrace?.includes('smooth')`)).toBe(true);
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await evaluate(`window.fleetScrollTrace.length=0;document.querySelector('.monitor-follow-task').click()`);
    await until(() => evaluate<boolean>(`document.querySelector('[data-agent-fleet]').scrollTop>0`));
    expect(await evaluate<boolean>(`window.fleetScrollTrace.includes('instant') && !window.fleetScrollTrace.includes('smooth')`)).toBe(true);
    await cdp('Emulation.setEmulatedMedia',{features:[]});
    await cdp('Page.removeScriptToEvaluateOnNewDocument',{identifier:scrollTrace.identifier});
    console.log('AGENT_FLEET_FOLLOW_OK initial smooth follow, model card header, manual pause and reduced-motion resume');

    if (process.env.WORKFLOW_ATLAS_PREVIEW) {
      const preview = { id:previewId, title:'设备借用审批', summary:'演示样例：同一设备在同一时段不重复批准', goal:'展示协作与证据', workspaceRoot:root,
        specVersion:'v1', stage:'execute' as const, createdAt:ago(37), artifactGate:'nonempty-files-v1' as const, nodeOrder:demoAgents.map((_,i)=>'task-'+i),
        nodes:Object.fromEntries(demoAgents.map((agentId,i)=>['task-'+i,{id:'task-'+i,agentId,title:demoNames[i]!,description:'',
          type:i===3?'review' as const:'implement' as const,dependsOn:i===3?['task-0']:[],attempts:0,maxAttempts:1,files:['doc-'+i+'.md']}])) };
      await store.emit({type:'run.created',at:ago(37),runId:previewId,run:preview});
      await store.emit({type:'node.completed',at:ago(25),runId:previewId,nodeId:'task-0',publishedCommit:commit,
        delivery:{revision,fileCount:1,files:[{path:'acceptance.md',bytes:242}],removed:[]},
        verification:{rule:'nonempty-files-v1',status:'passed',at:ago(25),commit,revision,
          checks:[{path:'acceptance.md',status:'passed',reason:'文件非空且已绑定提交'}]}});
      await store.emit({type:'node.started',at:ago(27),runId:previewId,nodeId:'task-1'});
      await store.emit({type:'node.failed',at:ago(11),runId:previewId,nodeId:'task-2',reason:'缺少交付说明',
        verification:{rule:'nonempty-files-v1',status:'failed',at:ago(11),checks:[{path:'entry.md',status:'failed',reason:'缺少文件'}]}});
      await store.emit({type:'node.completed',at:ago(4),runId:previewId,nodeId:'task-3'});
      await cdp('Emulation.setDeviceMetricsOverride',{width:1536,height:1120,deviceScaleFactor:1,mobile:false});
      await cdp('Page.navigate',{url:base+'/runs/'+previewId+'?view=monitor'});await openLedger();
      await until(() => evaluate<boolean>(`document.body.innerText.includes('设备借用审批') &&
        !!document.querySelector('[data-link="task:task-1"] .monitor-link-tracer') &&
        !!document.querySelector('.monitor-evidence [data-tone="issue"]') && !!document.querySelector('.monitor-span')`));
      const pic=await cdp<{data:string}>('Page.captureScreenshot',{format:'png'});
      await writeFile(process.env.WORKFLOW_ATLAS_PREVIEW,Buffer.from(pic.data,'base64'));
    }
  } finally {
    // Edge can hand off to another process and exit its launcher. Close the
    // isolated browser through the connected target, regardless of launcher PID.
    const client = socket;
    if (client?.readyState === WebSocket.OPEN) {
      const closed = new Promise<void>(resolve => client.addEventListener('close', () => resolve(), { once: true }));
      client.send(JSON.stringify({ id: 1_000_000, method: 'Browser.close' }));
      await Promise.race([closed, sleep(2000)]);
    }
    socket?.close();
    if (browser?.pid && browser.exitCode === null) browser.kill();
    app.server.closeAllConnections();
    await app.close();
    vi.unstubAllEnvs();
    // Retry at the root only. Recursive retries multiply for nested locked directories.
    for (let attempt = 0; ; attempt++) {
      try {
        await rm(root, { recursive: true, force: true });
        break;
      } catch (error) {
        if (attempt >= 6) throw error;
        await sleep(150 * (attempt + 1));
      }
    }
  }
}, 30000);
