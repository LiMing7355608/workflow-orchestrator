import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentProfile } from '@orchestrator/core';
import type { ModelDirectory } from './model-providers.js';
import { ProviderError } from './model-providers.js';
import { resolveExecutable } from './probe.js';
import { reasoningOptions } from './reasoning.js';
import { listAcpModels } from './runners/acp.js';

const execFileAsync = promisify(execFile);
const validId = /^[a-zA-Z0-9][a-zA-Z0-9_.:/@#-]*$/;

export function parseCliModels(kind: NonNullable<AgentProfile['cliModelCatalog']>, output: string): ModelDirectory['models'] {
  const text = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  let ids: string[];
  if (kind === 'opencode') {
    ids = text.split(/\r?\n/).map((line) => line.trim())
      .filter((line) => /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9]/.test(line) && validId.test(line));
  } else {
    const option = /^[ \t]+--model[ \t]+[^\r\n]*(?:\r?\n(?![ \t]+(?:--[a-z]|-[a-zA-Z],)).*)*/mi.exec(text)?.[0] ?? '';
    ids = (/(?:currently supported|supported models|支持的模型)\s*[:：]\s*\(([^)]*)\)/i.exec(option)?.[1] ?? '')
      .split(/[,，]/).map((item) => item.trim()).filter((item) => validId.test(item));
  }
  return [...new Set(ids)].filter((id) => id.length <= 512).map((id) => {
    const separator = id.indexOf('/');
    return kind === 'opencode'
      ? { id, name: id.slice(separator + 1), group: id.slice(0, separator) }
      : { id, name: id };
  });
}

interface OpenCodeVariant { id?: unknown; settings?: Record<string, unknown> }
interface OpenCodeModel { id?: unknown; providerID?: unknown; name?: unknown; enabled?: boolean; variants?: OpenCodeVariant[] }

export function parseOpenCodeCatalog(stdout: string): ModelDirectory['models'] {
  const body = JSON.parse(stdout) as { data?: OpenCodeModel[] };
  if (!Array.isArray(body.data)) return [];
  return body.data.flatMap((entry) => {
    if (!entry || entry.enabled === false || typeof entry.id !== 'string' || typeof entry.providerID !== 'string') return [];
    const id = entry.providerID + '/' + entry.id;
    if (id.length > 512 || !validId.test(id)) return [];
    const variants = Array.isArray(entry.variants) ? entry.variants : [];
    const levels = variants.filter((variant) => variant?.settings &&
      Object.keys(variant.settings).some((key) => /reasoning|thinking|effort|budgetTokens/i.test(key))).map((variant) => variant.id);
    return [{ id, group: entry.providerID, name: typeof entry.name === 'string' ? entry.name : entry.id, reasoning: reasoningOptions(levels) }];
  });
}

export async function listCliModels(agent: AgentProfile, cwd: string, selected?: string): Promise<ModelDirectory> {
  const kind = agent.cliModelCatalog!;
  const executable = await resolveExecutable(agent.launch.bin);
  if (!executable) throw new ProviderError('当前未找到客户端，请先重新探测。', 404);
  const execute = (flags: string[]) => execFileAsync(executable.command, [...executable.prefixArgs, ...flags], {
    cwd, timeout: 12_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  });
  let models: ModelDirectory['models'] = [];
  if (kind === 'opencode' && !/^v?1\./.test(agent.version ?? '')) {
    models = await execute(['api', 'model.list']).then(({ stdout }) => parseOpenCodeCatalog(stdout)).catch(() => []);
  }
  if (kind === 'codebuddy') {
    const { stdout } = await execute(['--help']);
    const flags = /^\s*--effort\s+[^\r\n]*\(([^)]*)\)/m.exec(stdout)?.[1]?.split(',').map((value) => value.trim());
    if (flags?.length) {
      const directory = await listAcpModels({ ...agent, launch: { ...agent.launch, args: ['--acp'] } }, cwd, selected).catch(() => undefined);
      if (directory?.models.length) {
        return { ...directory, source: 'CodeBuddy 会话模型与档位',
          models: directory.models.map((model) => ({ ...model, reasoning: reasoningOptions(
            model.reasoning?.levels.filter(({ id }) => flags.includes(id)).map(({ id }) => id) ?? [], model.reasoning?.defaultId,
          ) })) };
      }
    }
    models = parseCliModels(kind, stdout);
  }
  if (!models.length) {
    const { stdout } = await execute(kind === 'opencode' ? ['models'] : ['--help']);
    models = parseCliModels(kind, stdout);
  }
  const source = kind === 'opencode' ? 'OpenCode 本机模型目录' : 'CodeBuddy CLI 支持的模型';
  return {
    models, source, checkedAt: new Date().toISOString(),
    message: models.length ? undefined : '客户端没有返回可选择的模型。可以刷新列表或手动填写模型 ID。',
  };
}
