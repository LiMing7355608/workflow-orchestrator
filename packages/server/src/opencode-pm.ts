import { mkdtemp, rm } from 'node:fs/promises';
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
      const cwd = await mkdtemp(join(tmpdir(), 'workflow-pm-'));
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
        const runner = new SpawnAgentRunner(registry, undefined, env);
        let usedTool = false;
        const result = await runner.run({
          ...request, cwd, bin: 'opencode', sessionId: undefined,
          argv: ['opencode', 'run', '--standalone', '--archived', '--format', 'json', '-m', request.model],
          stdin: request.prompt ?? request.stdin,
        }, chunk => {
          try {
            const row = JSON.parse(chunk);
            if (row.type === 'tool_use') usedTool = true;
            else onChunk(chunk);
          } catch { /* Ignore non-structured stdout from the CLI. */ }
        });
        return usedTool ? { ok:false, exitCode:1, output:'', error:'受限 OpenCode 返回了工具调用，已丢弃本轮结果。' } : result;
      } finally {
        await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      }
    },
  };
}
