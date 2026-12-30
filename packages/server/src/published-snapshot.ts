import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { projectRunPath } from './project-files.js';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { extname, relative } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const MiB = 1024 * 1024;
const oid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const part = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
export type PublishedBlob = { hash: string; size: number };
export class SnapshotError extends Error {}
export class SnapshotChanged extends SnapshotError {}

async function boundedGit(root: string, bytes: number, ...args: string[]): Promise<Buffer> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const { stdout } = await exec('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd: root, windowsHide: true, timeout: 5000, maxBuffer: bytes + 1024, encoding: 'buffer',
    env: { ...env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_OPTIONAL_LOCKS: '1' },
  });
  return stdout;
}

const git = (root: string, ...args: string[]) => boundedGit(root, MiB, ...args);

// Both readers pin the recorded run/node ref and the registered repository. In
// particular, never discover a parent repository if a project directory moves.
export async function checkPublishedRef(root: string, runId: string, nodeId: string, commit: string) {
  if (!oid.test(commit) || ![runId, nodeId].every(value => part.test(value) && !value.includes('..') &&
      !value.endsWith('.') && !value.endsWith('.lock')) || !(await lstat(root)).isDirectory()) {
    throw new SnapshotError('该节点没有可读取的本地发布版本。');
  }
  const ref = 'refs/orchestrator/published/' + runId + '/' + nodeId + '/commit';
  const [top, version] = (await git(root, 'rev-parse', '--show-toplevel', '--verify', ref + '^{commit}'))
    .toString('utf8').trimEnd().split(/\r?\n/);
  if (!top || version !== commit) {
    throw new SnapshotChanged('已发布版本发生变化，请刷新后重新预览。');
  }
  if (relative(await realpath(top), await realpath(root)) === '') return;
  // Only accept a parent repository explicitly recorded at delivery time.
  const binding = await readFile(await projectRunPath(root, runId, 'repository.json'), 'utf8').catch(() => '');
  if (binding !== JSON.stringify({ root, repository: await realpath(top) })) {
    throw new SnapshotChanged('已发布版本发生变化，请刷新后重新预览。');
  }
}

// -z preserves spaces and Unicode. Only regular blobs qualify, never links or submodules.
// The old unversioned static preview may have no receipt; receipt-bound reads always
// pass an explicit allowlist, including [] for deletion-only deliveries.
export async function publishedBlobs(root: string, runId: string, nodeId: string, commit: string, paths?: string[]) {
  await checkPublishedRef(root, runId, nodeId, commit);
  const blobs = new Map<string, PublishedBlob>();
  const allowed = paths && new Set(paths);
  if (paths?.length === 0) return blobs;
  const targets = paths ?? [];
  let start = 0;
  do {
    let end = start, length = 0;
    while (end < targets.length && length < 12_000) length += targets[end++]!.length + 3;
    const data = await git(root, 'ls-tree', '--full-tree', '-r', '-l', '-z', commit, '--', ...targets.slice(start, end));
    for (const entry of new TextDecoder('utf-8', { fatal: true }).decode(data).split('\0')) {
      const match = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t([^\r\n]+)$/.exec(entry);
      if (!match || !oid.test(match[1]!)) continue;
      const path = match[3]!;
      if (allowed && !allowed.has(path)) continue;
      blobs.set(path, { hash: match[1]!, size: Number(match[2]) });
    }
    start = end;
  } while (start < targets.length);
  return blobs;
}

export async function readPublishedBlob(root: string, blob: PublishedBlob, maxBytes = MiB) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > 4 * MiB || !Number.isSafeInteger(blob.size) || blob.size < 0 || !oid.test(blob.hash) || blob.size > maxBytes) throw new SnapshotError('文件超过预览限制。');
  const data = await boundedGit(root, blob.size, 'cat-file', 'blob', blob.hash);
  const hash = createHash(blob.hash.length === 64 ? 'sha256' : 'sha1')
    .update('blob ' + data.length + '\0').update(data).digest('hex');
  if (data.length !== blob.size || hash !== blob.hash) throw new SnapshotError('交付文件读取不完整，请重试。');
  return data;
}

const imageTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'],
  ['.webp', 'image/webp'], ['.avif', 'image/avif'],
]);
const source = /\.(?:tsx?|jsx?|[cm][jt]s|html?|css|scss|less|vue|svelte|astro|json[c5]?|mdx?|txt|ya?ml|toml|xml|svg|csv|tsv|sql|graphql|py|rb|php|go|rs|cs|swift|kt|java|dart|lua|c|h|cc|cpp|hpp|sh|ps1|cmd|bat|ini|conf|properties)$/i;
const privateName = /(?:^|\/)(?:\.|(?:id_rsa|id_ed25519|id_dsa|id_ecdsa|credentials?|secrets?|private[-_]?key|service[-_]?account|access[-_]?token|api[-_]?key|password)(?:[._/-]|$))|\.(?:pem|p12|key|pfx|jks|keystore)$/i;

// Only the separate owner-approved merged snapshot may export large, receipt-listed immutable blobs.
export async function readConditionalBlob(root:string,blob:PublishedBlob,maxBytes:number){
 if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>96*1024*1024||!Number.isSafeInteger(blob.size)||blob.size<0||blob.size>maxBytes||!oid.test(blob.hash))throw new SnapshotError('试用交付文件过大或无效。');
 const data=await boundedGit(root,blob.size,'cat-file','blob',blob.hash);
 if(data.length!==blob.size||createHash(blob.hash.length===64?'sha256':'sha1').update('blob '+data.length+'\0').update(data).digest('hex')!==blob.hash)throw new SnapshotError('试用交付文件与冻结版本不符。');
 return data;
}
export function fileKind(path: string, bytes: number) {
  if (privateName.test(path)) return 'restricted';
  if (imageTypes.has(extname(path).toLowerCase())) return bytes <= MiB ? 'image' : 'large';
  if (source.test(path) || /(^|\/)(?:Dockerfile|Makefile|LICENSE|README)$/i.test(path)) {
    return bytes <= MiB / 2 ? 'text' : 'large';
  }
  return 'binary';
}

// Source is returned as plain JSON text only. Do not pass on common secret material
// even if committed under an ordinary-looking name.
export function checkedText(data: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) throw new SnapshotError('该文件不是可读的 UTF-8 文本。');
  const keyMaterial = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[a-zA-Z0-9_-]{16,}|\bBearer\s+\S{12,}/i;
  // A TypeScript property declaration like token: string; is not an assigned secret.
  const assigned = /(?:password|api[_-]?key|client[_-]?secret|access[_-]?token|secret|token)(?!\s*:\s*(?:string|number|boolean|unknown|never)\s*[,;}])["']?\s*[:=]\s*["']?[^\s"'{};]{6,}/i;
  const credentials = /https?:\/\/[^\s/:@]+:[^\s/@]+@/i;
  if (keyMaterial.test(text) || assigned.test(text) || credentials.test(text)) {
    throw new SnapshotError('文件可能含有敏感信息，已停止预览。');
  }
  return text;
}

export function imageType(path: string, data: Buffer) {
  const type = imageTypes.get(extname(path).toLowerCase());
  const header = data.toString('latin1', 0, 12);
  if ((type === 'image/png' && header.startsWith('\x89PNG\r\n\x1a\n')) ||
      (type === 'image/jpeg' && header.startsWith('\xff\xd8\xff')) ||
      (type === 'image/gif' && /^GIF8[79]a/.test(header)) ||
      (type === 'image/webp' && header.startsWith('RIFF') && header.endsWith('WEBP')) ||
      (type === 'image/avif' && /ftypavi[fs]$/.test(header))) return type;
  throw new SnapshotError('图片内容与格式不一致，无法预览。');
}
