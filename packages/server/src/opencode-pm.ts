import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRunRequest, AgentRunner } from '@orchestrator/core';
import type { ProcessRegistry } from './registry.js';
import { SpawnAgentRunner } from './runners.js';

const modelId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*(?:#[a-zA-Z0-9_.-]+)?$/;
const deny = { '*': 'deny' };

export function restrictedOpenCode(agent: { id: string; launch: { bin: string; parser?: string } } | undefined) {
  return agent?.id === 'opencode' && agent.launch.bin === 'opencode' && agent.launch.parser === 'opencode-json';
}

/** Hold credentials in OpenCode's normal account store, but load no project
 * or personal OpenCode configuration and override permissions out of band. */
export function createOpenCodePmRunner(registry?: ProcessRegistry): AgentRunner {
  return {
    async run(request: AgentRunRequest, onChunk) {
      if (request.agentId !== 'opencode' || !request.model || !modelId.test(request.model)) {
        return { ok: false, exitCode: null, output: '', error: '请选择 OpenCode 的具体模型。' };
      }
      // Do not silently replace an explicitly selected reasoning option with the provider default.
      const effort=request.reasoningEffort;
      if(effort&&!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(effort))
        return {ok:false,exitCode:null,output:'',error:'OpenCode 所选档位无效。'};
      const usesVariant=Boolean(effort&&request.argv.some((arg,i)=>arg==='--variant'&&request.argv[i+1]===effort));
      const model=effort?request.model.split('#')[0]+(usesVariant?'':'#'+effort):request.model;
      if(!modelId.test(model))return {ok:false,exitCode:null,output:'',error:'OpenCode 所选模型或档位无效。'};
      const cwd = await mkdtemp(join(await realpath(tmpdir()), 'workflow-pm-'));
      try {
        const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^OPENCODE_/i.test(name)));
        Object.assign(env, {
          OPENCODE_CONFIG_DIR: cwd,
          OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: deny, autoupdate: false }),
          OPENCODE_PERMISSION: JSON.stringify(deny),
          OPENCODE_DISABLE_PROJECT_CONFIG: '1',
          OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
          OPENCODE_DISABLE_CLAUDE_CODE: '1',
          OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
          OPENCODE_PURE: '1',
        });
        const runner = new SpawnAgentRunner(registry, undefined, env, false);
        // This dedicated runner bypasses AgentActivity. Bind each planning/check/supervisor
        // invocation to a host ID, never a CLI-provided session or tool identifier.
        request.onCallStart?.(randomUUID());
        let usedTool = false;
        let replyBytes = 0;
        let overflow = false;
        // Keep only already-public answer rows; preserve their order relative to usage.
        // Tool/diagnostic receipts themselves need not wait for a proposed answer.
        let pending: {chunk:string; answer:boolean}[] = [];
        const release = (answers: boolean) => {
          for (const row of pending) if (answers || !row.answer) onChunk(row.chunk);
          pending = [];
        };
        const result = await runner.run({
          ...request, cwd, bin: 'opencode', sessionId: undefined,
          argv: ['opencode', 'run', '--standalone', '--archived', '--format', 'json', '-m', model, ...(usesVariant?['--variant',effort!]:[])],
          stdin: request.prompt ?? request.stdin,
        }, chunk => {
          try {
            const row = JSON.parse(chunk);
            // SpawnAgentRunner's OpenCodePublicStream has already removed private frames,
            // argv, paths, results and arbitrary tool labels. Report actual tool receipts
            // immediately, but never release a plan/reply before the whole turn is checked:
            // the planner is otherwise allowed to recover a DAG even from a failed turn.
            if (row.type === 'tool_use') {
              usedTool = true;
              release(false);
              onChunk(chunk);
            } else if (row.type === 'text') {
              if (usedTool || overflow || typeof row.part?.text !== 'string') return;
              replyBytes += Buffer.byteLength(chunk);
              if (replyBytes > 512_000) { overflow = true; release(false); }
              else pending.push({chunk,answer:true});
            } else if (row.type === 'step_finish' || row.type === 'error') {
              if (!pending.length) onChunk(chunk);
              else if ((replyBytes += Buffer.byteLength(chunk)) <= 512_000) pending.push({chunk,answer:false});
              else { overflow = true; release(false); onChunk(chunk); }
            }
            // Standalone archived sessions are never resumed. Do not expose their native IDs.
          } catch { /* Ignore non-structured stdout from the CLI. */ }
        });
        if (usedTool || overflow) {
          const message = usedTool ? '受限 OpenCode 报告了工具调用，已丢弃本轮结果。' : '受限 OpenCode 回复超过长度限制，已丢弃本轮结果。';
          onChunk(JSON.stringify({type:'error',message})+'\n');
          return { ok:false, exitCode:1, output:'', error:message };
        }
        const answer = result.ok ? pending.filter(row => row.answer).map(row => row.chunk).join('') : '';
        release(result.ok);
        return { ...result, output:answer };
      } finally {
        await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      }
    },
  };
}
