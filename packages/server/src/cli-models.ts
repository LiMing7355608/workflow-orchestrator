import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentProfile } from '@orchestrator/core';
import type { ModelDirectory } from './model-providers.js';
import { ProviderError } from './model-providers.js';
import { resolveExecutable } from './probe.js';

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

export async function listCliModels(agent: AgentProfile, cwd: string): Promise<ModelDirectory> {
  const kind = agent.cliModelCatalog!;
  const executable = await resolveExecutable(agent.launch.bin);
  if (!executable) throw new ProviderError('当前未找到客户端，请先重新探测。', 404);
  const flags = kind === 'opencode' ? ['models'] : ['--help'];
  const { stdout } = await execFileAsync(executable.command, [...executable.prefixArgs, ...flags], {
    cwd, timeout: 12_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  });
  const models = parseCliModels(kind, stdout);
  const source = kind === 'opencode' ? 'OpenCode 本机模型目录' : 'CodeBuddy CLI 支持的模型';
  return {
    models, source, checkedAt: new Date().toISOString(),
    message: models.length ? undefined : '客户端没有返回可选择的模型。可以刷新列表或手动填写模型 ID。',
  };
}
