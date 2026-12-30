import { cliChildEnv } from './runners/child-env.js';
import { realpathSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve as resolvePath } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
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

interface OpenCodeVariant { id?: unknown; disabled?: boolean; settings?: Record<string, unknown> }

function reasoningSetting(value: unknown, depth = 0): boolean {
  return depth < 5 && value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).some(([key, nested]) => /reasoning|thinking|effort|budgetTokens/i.test(key) || reasoningSetting(nested, depth + 1));
}

/** v1.2+ writes a provider/model header followed by pretty-printed JSON, not NDJSON.
 * Read only published variant settings; a model being reasoning-capable does not prove a level. */
export function parseVerboseOpenCodeCatalog(stdout: string): ModelDirectory['models'] {
  const lines = stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/);
  const result = new Map<string, ModelDirectory['models'][number]>();
  for (let i = 0; i < lines.length; i++) {
    const id = lines[i]!.trim();
    if (id.length > 512 || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9]/.test(id) || !validId.test(id) || lines[i + 1]?.trim() !== '{') continue;
    const start = i + 1;
    let end = start + 1;
    while (end < lines.length && lines[end] !== '}') end++;
    if (end >= lines.length) break;
    i = end;
    try {
      const raw = JSON.parse(lines.slice(start,end + 1).join('\n'));
      const slash = id.indexOf('/');
      if (!raw || typeof raw !== 'object' || raw.id !== id.slice(slash + 1) ||
          raw.providerID !== id.slice(0,slash) || raw.enabled === false) continue;
      const levels = Object.entries(raw.variants ?? {}).filter(([, value]) => value && typeof value === 'object' &&
        !Array.isArray(value) && !('disabled' in value && value.disabled === true) && reasoningSetting(value)).map(([key]) => key);
      result.set(id,{ id, group: raw.providerID, name: typeof raw.name === 'string' ? raw.name : raw.id,
        reasoning: reasoningOptions(levels) });
    } catch { /* Partial or foreign metadata cannot prove any variant. */ }
  }
  return [...result.values()];
}
interface OpenCodeModel { id?: unknown; providerID?: unknown; name?: unknown; enabled?: boolean; variants?: OpenCodeVariant[] }

function physicalDirectory(path: string) {
  try { return realpathSync.native(path); } catch { return resolvePath(path); }
}

export function parseOpenCodeCatalog(stdout: string, expectedDirectory?: string): ModelDirectory['models'] {
  const body = JSON.parse(stdout) as { data?: OpenCodeModel[]; location?: {directory?:unknown} };
  // v2 API runs in a background service. argv cwd alone is not evidence of location.
  if (expectedDirectory) {
    const location = body?.location?.directory;
    const canonical = (value: string) => process.platform === 'win32' ? physicalDirectory(value).toLowerCase() : physicalDirectory(value);
    if (typeof location !== 'string' || canonical(location) !== canonical(expectedDirectory))
      throw new ProviderError('OpenCode 模型目录没有确认当前工作区，未采用其他工作区的模型或档位。', 409);
  }
  if (!Array.isArray(body.data)) return [];
  return body.data.flatMap((entry) => {
    if (!entry || (expectedDirectory ? entry.enabled !== true : entry.enabled === false) || typeof entry.id !== 'string' || typeof entry.providerID !== 'string') return [];
    const id = entry.providerID + '/' + entry.id;
    if (id.length > 512 || !validId.test(id)) return [];
    const variants = Array.isArray(entry.variants) ? entry.variants : [];
    const levels = variants.filter((variant) => variant && variant.disabled !== true && reasoningSetting(variant.settings)).map((variant) => variant.id);
    return [{ id, group: entry.providerID, name: typeof entry.name === 'string' ? entry.name : entry.id, reasoning: reasoningOptions(levels) }];
  });
}

/** OpenCode v2 can first serve an enabled but incomplete list from a newly created
 * worktree. Native 'models' starts that cwd's provider discovery; its plain-text
 * IDs are never an authorization (or evidence of reasoning tiers). Require a
 * subsequent enabled, fully qualified row from an API response attesting that cwd.
 * A hard overall budget also applies to child processes and intermittent errors. */
export async function scopedOpenCodeModels(cwd:string, selected:string|undefined,
  execute:(flags:string[],timeoutMs:number)=>Promise<{stdout:string}>,
  clocks:{now:()=>number;sleep:(ms:number)=>Promise<void>}={now:Date.now,sleep:delay}) {
  const deadline=clocks.now()+45_000;
  const args=['api','model.list','--header','x-opencode-directory:'+encodeURIComponent(physicalDirectory(cwd))];
  let warm=false, models:ModelDirectory['models']=[];
  let nativeHint:Set<string>|undefined;
  const budget=()=>Math.min(12_000,Math.max(0,deadline-clocks.now()));
  async function hydrate(){
    warm=true;
    if(!budget())return;
    try {
      const {stdout}=await execute(['models'],budget());
      nativeHint=new Set(parseCliModels('opencode',stdout).map(row=>row.id));
    }catch{/* Only the scoped API response can attest the selection. */}
  }
  // Without a requested ID, provider enumeration supplies a readiness hint for the picker.
  if(!selected)await hydrate();
  for(const wait of [0,350,1000,2000,4000,6000,8000,8000,8000,4000]){
    if(wait>=deadline-clocks.now())break;
    if(wait)await clocks.sleep(wait);
    const timeout=budget();if(!timeout)break;
    try{
      const {stdout}=await execute(args,timeout);
      models=parseOpenCodeCatalog(stdout,cwd);
    }catch(error){
      if(error instanceof ProviderError)throw error; // a foreign location must never authorize this run
      models=[];
    }
    if(selected ? models.some(m=>m.id===selected) : models.length&&(!nativeHint?.size||[...nativeHint].every(id=>models.some(m=>m.id===id))))return models;
    if(!warm)await hydrate();
  }
  if(selected)throw new ProviderError('当前工作树的 OpenCode 目录未能确认已启用的精确模型「'+selected+'」。未使用其他工作区或模型，也未发送任务；请核对客户端后刷新重试。',503);
  if(!models.length)throw new ProviderError('OpenCode 尚未发布当前工作区的模型目录；请稍后刷新。',503);
  // A picker may show the rows actually attested by the scoped API, never the bootstrap list.
  return models;
}

export async function listCliModels(agent: AgentProfile, cwd: string, selected?: string, env?:NodeJS.ProcessEnv): Promise<ModelDirectory> {
  const kind = agent.cliModelCatalog!;
  const executable = await resolveExecutable(agent.launch.bin);
  if (!executable) throw new ProviderError('当前未找到客户端，请先重新探测。', 404);
  const execute = (flags: string[], timeoutMs = 12_000) => execFileAsync(executable.command, [...executable.prefixArgs, ...flags], {
    cwd: kind === 'opencode' ? physicalDirectory(cwd) : cwd, env: cliChildEnv(env), timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  });
  let models: ModelDirectory['models'] = [];
  if (kind === 'opencode' && !/^v?1\./.test(agent.version ?? '')) {
    models = await scopedOpenCodeModels(cwd,selected,execute);
  }
  if (kind === 'opencode' && /^v?1\./.test(agent.version ?? '')) {
    models = await execute(['models', '--verbose']).then(({ stdout }) => parseVerboseOpenCodeCatalog(stdout)).catch(() => []);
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
