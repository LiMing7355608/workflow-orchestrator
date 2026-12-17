import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { SavedTaskFiles, TaskDeliverable } from '@orchestrator/core';
import type { Dag } from '@orchestrator/planner';
import { archiveSafePath } from './project-zip.js';

export const applicationInstruction = [
  '## 应用交付 · 必须提交可运行的源代码',
  '请在每条集成路径的实施任务 deliverables 中明确声明应用入口（如 index.html、frontend/index.html、backend/main.py、src/main.ts 或 Main.java）和所需源码，写明启动方式和可观察的验收行为。',
  '必须有本次新增或修改的实际应用代码。只提交文档、配置、测试或空壳不算完成。运行环境与功能需要另行实测。',
].join('\n');

export const missingEntryMessage = '应用交付缺少入口。请在每条合并路径上声明非删除的源码入口，如 index.html、backend/main.py 或 src/main.ts；文档类任务请取消「要求应用源码」。';

function sourcePath(path: string): boolean {
  return archiveSafePath(path) &&
    !/(^|\/)(?:docs?|readme|documentation|tests?|__tests__|examples?|coverage|fixtures?|workflow-launch(?:-\d+)?|文档|测试)(\/|$)|\.(?:test|spec|config|d)\.[^/]+$/i.test(path) &&
    /\.(?:html?|[cm]?[jt]sx?|vue|svelte|py|php|rb|rs|go|c|cpp|cc|cs|java|kt|swift|dart|gd|scala)$/i.test(path);
}

function entryPath(path: string): boolean {
  return sourcePath(path) && /^(?:index\.html?|(?:index|main|app|server|__main__|run|cli|program|manage|wsgi|asgi|calculator|game|page|MainActivity|[\w-]+Application)\.[a-z]+)$/i.test(posix.basename(path));
}

/** A source task in a different branch cannot supply this merge's entry. */
export function missingApplicationMerges(dag: Dag): string[] {
  const nodes = new Map(dag.nodes.map(node => [node.id, node]));
  return dag.nodes.filter(node => node.action === 'merge').filter(merge => {
    const seen = new Set<string>();
    const pending = [...merge.dependsOn];
    while (pending.length) {
      const id = pending.pop()!;
      const node = nodes.get(id);
      if (!node || seen.has(id)) continue;
      seen.add(id);
      if (node.type === 'implement' && node.deliverables?.some(d => d.kind !== 'remove' && entryPath(d.path))) return false;
      pending.push(...node.dependsOn);
    }
    return true;
  }).map(node => node.id);
}

// Stream through comments even when the file has many unclosed openers.
function withoutBlocks(raw: string, start: string, end: string) {
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < raw.length) {
    const i = raw.indexOf(start, cursor);
    if (i < 0) { parts.push(raw.slice(cursor)); break; }
    parts.push(raw.slice(cursor, i));
    const j = raw.indexOf(end, i + start.length);
    if (j < 0) break;
    cursor = j + end.length;
  }
  return parts.join('');
}

const maxBytes = 2 * 1024 * 1024;
const sourceError = '应用交付未通过：请重置实现任务并提交有效入口和实际源码，核对本地脚本引用后再审批。文档、空文件、旧项目和自动生成的启动器不算应用。';

/** Only files from the filtered, not-yet-published Git archive. No interpreter or dependency is invoked. */
async function readSource(root: string, path: string, manifest = false) {
  if (manifest ? !archiveSafePath(path) : !sourcePath(path)) return;
  let file = root;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    file = join(file, part);
    const s = await lstat(file).catch(() => undefined);
    if (!s || s.isSymbolicLink()) return;
    if (index < parts.length - 1 ? !s.isDirectory() : !s.isFile() || s.size < 1 || s.size > maxBytes) return;
  }
  const data = await readFile(file);
  if (data.includes(0)) return;
  const raw = data.toString('utf8');
  if (raw.includes('\uFFFD')) return;
  const text = withoutBlocks(withoutBlocks(raw, '<!--', '-->'), '/*', '*/')
    .replace(/^[ \t]*(?:#|\/\/).*$/gm, '').trim();
  if (!text || /^(?:todo|fixme|placeholder|待实现|待开发|占位|pass|\.\.\.)[.;。\s]*$/i.test(text)) return;
  return { text, hash: createHash('sha256').update(data).digest('hex') };
}

function containsProgram(text: string) {
  return /(?:\b[a-z_$\d][\w$.\]]{0,128}\s*\(|\b(?:import|export|class|func|fn|def|package|require|return|print|echo)\s+|\b[\w$]{1,128}\s*=\s*[^=]|\b(?:public|static|void)\s+|=>|<\w+[\s>])/i.test(text);
}

async function htmlEntry(root: string, path: string, text: string) {
  if ((text.match(/<script\b/gi)?.length ?? 0) > 48) return false;
  const scripts = text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi);
  let hasLocalCode = false;
  const scriptsChecked = new Set<string>();
  for (const [, attrs, body] of scripts) {
    if (/\btype\s*=\s*['"]?(?:application\/(?:json|ld\+json)|importmap)\b/i.test(attrs!)) continue;
    const src = /(?:^|\s)src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs!);
    if (!src) {
      if (body && containsProgram(body)) hasLocalCode = true;
      continue;
    }
    const value = (src[1] ?? src[2] ?? src[3] ?? '').split(/[?#]/)[0]!;
    if (!value || /^(?:[a-z]+:|\/\/)/i.test(value)) continue;
    const local = posix.join(posix.dirname(path), value.replace(/^\//, ''));
    if (scriptsChecked.has(local)) continue;
    scriptsChecked.add(local);
    if (scriptsChecked.size > 24 || !/\.[cm]?[jt]sx?$/i.test(local)) return false;
    const file = await readSource(root, local);
    if (!file || !containsProgram(file.text)) return false;
    hasLocalCode = true;
  }
  return hasLocalCode || /<(?:button|input|select|textarea|form|video|audio|details)[\s>]|<a\s+[^>]{0,512}href\s*=/i.test(text);
}

/**
 * Prove that a declared entry AND changed source survived the exact exported revision.
 * The application's launch helpers are created later and cannot satisfy this check.
 * A matching receipt is not a claim that the program compiles, starts or meets its spec.
 */
export async function inspectApplication(root: string, items: readonly TaskDeliverable[],
  changed: ReadonlySet<string>, commit: string, revision: string, repair = false): Promise<NonNullable<SavedTaskFiles['application']>> {
  const paths = items.filter(d => d.kind !== 'remove' && sourcePath(d.path)).map(d => d.path);
  let entry: { path: string; hash: string } | undefined;
  let updated = false;
  for (const path of paths) {
    if (!entryPath(path) && (updated || !changed.has(path))) continue;
    const file = await readSource(root, path);
    if (!file) {
      if (entryPath(path)) throw new Error(sourceError);
      continue;
    }
    if (/\.html?$/i.test(path)) {
      if (!await htmlEntry(root, path, file.text)) {
        if (entryPath(path)) throw new Error(sourceError);
        continue;
      }
    } else if (!containsProgram(file.text)) continue;
    if (changed.has(path)) updated = true;
    if (!entry && entryPath(path)) entry = { path, hash: file.hash };
  }
  // An app repair may only change the dependency declarations; never count
  // such a manifest as the entry or as fresh application code on a first run.
  if (repair && entry && !updated) {
    for (const { path, kind } of items) {
      if (kind === 'remove' || !changed.has(path) || !archiveSafePath(path) ||
          !/^(?:(?:frontend|backend)\/)?(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|requirements\.txt|pyproject\.toml|vite\.config\.[cm]?[jt]s)$/.test(path)) continue;
      const config = await readSource(root, path, true);
      if (config) { updated = true; break; }
    }
  }
  if (entry && updated) {
    return { rule: 'source-entry-v1', commit, revision, entry: entry.path, entrySha256: entry.hash, behavior: 'not-executed' };
  }
  throw new Error(sourceError);
}
