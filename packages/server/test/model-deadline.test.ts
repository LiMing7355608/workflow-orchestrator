import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { Agent as Dispatcher } from 'undici';
import { expect, it, vi } from 'vitest';
import { HttpModelRunner } from '../src/model-providers.js';
import { TextTurnFailure, runTextTurn } from '../src/text-turn.js';
import type { AgentProfile, AgentRunRequest } from '@orchestrator/core';

it('sends the selected deliberation deadline to the actual HTTP transport and distinguishes endpoint timeout', async () => {
  let hits = 0;
  const server = createServer(async (req, res) => {
    hits++;
    let json = '';
    for await (const part of req) json += part;
    const { model } = JSON.parse(json);
    if (model === 'gateway' || model === 'upstream') {
      res.writeHead(model === 'gateway' ? 504 : 408,{ 'x-request-id': 'fixture-id' }).end();
    } else if (model === 'partial') {
      res.writeHead(200, { 'content-type':'text/event-stream', 'x-request-id': 'fixture-sse' });
      res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
      // Deliberately never complete; the local absolute deadline must cancel the response.
    } else {
      res.writeHead(200, { 'content-type':'application/json' }).end(JSON.stringify({
        choices:[{ message:{ content:'OK' }, finish_reason:'stop' }],
      }));
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Expected loopback address');
  const input = { label:'Fixture', protocol:'openai' as const, baseUrl:'http://127.0.0.1:' + addr.port, model:'fixture' };
  const runner = new HttpModelRunner({ get: () => ({ id: 'fixture', ...input }), resolveProvider: async () => input });
  const job = { agentId:'fixture', runId:'r', nodeId:'n', cwd:tmpdir(), prompt:'fixture' };
  const profile: AgentProfile = {
    id:'fixture', label:'Fixture', vendor:'fixture', logo:'', transport:'http-model', availability:'ready', enabled:true,
    timeoutMs:240_000, longTurnTimeoutMs:900_000, launch:{bin:'http-model', args:[], parser:'plain', stdin:true},
    capabilities:{streaming:true,structured:true,resume:false,tools:false}, session:{derive:'none',resumeArgs:[]},
    permissionArgs:{default:[], 'accept-edits':[], auto:[], 'bypass-permissions':[]},
  };
  const deadline = vi.spyOn(AbortSignal,'timeout');
  const dispatch = vi.spyOn(Dispatcher.prototype,'dispatch');
  try {
    await expect(runTextTurn(runner,profile,{...job,longTurn:true})).resolves.toEqual(['OK']);
    expect(deadline).toHaveBeenCalledWith(900_000);
    const configured = { ...profile, timeoutMs:40_000, longTurnTimeoutMs:undefined };
    await expect(runTextTurn(runner,configured,{...job,longTurn:true})).resolves.toEqual(['OK']);
    expect(deadline).toHaveBeenCalledWith(40_000);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ headersTimeout:0,bodyTimeout:0 }), expect.anything());

    for (const [model,status] of [['gateway',504],['upstream',408]] as const) {
      const reason = await runTextTurn(runner,profile,{...job,longTurn:true,model}).catch((error: unknown) => error);
      expect(reason).toBeInstanceOf(TextTurnFailure);
      expect(reason).toMatchObject({ message:expect.stringContaining('网关提前终止'),
        diagnostic:{ status, timeoutSource:'provider', requestId:'fixture-id' } });
    }

    const req: AgentRunRequest = { ...job, bin:'http-model', argv:[], timeoutMs:600, policy:'default', model:'partial' };
    const partial = await runner.run(req,() => {});
    expect(partial).toMatchObject({ ok:false, output:'partial', timedOut:true,
      diagnostic:{ kind:'timeout',timeoutSource:'overall',limitMs:600,requestId:'fixture-sse' } });

    const controller = new AbortController();
    const stopped = await runner.run({ ...req, signal:controller.signal },() => controller.abort());
    expect(stopped).toMatchObject({ ok:false, cancelled:true, timedOut:false });
    expect(hits).toBe(6);
  } finally {
    deadline.mockRestore(); dispatch.mockRestore();
    const closed = once(server,'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}, 8_000);
