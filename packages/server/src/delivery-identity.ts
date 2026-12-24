import { createHash } from 'node:crypto';
import { openSingleFile } from './single-file.js';
import { join } from 'node:path';

/** Filesystem identifiers are separate from localized project titles and Git tags. */
export function asciiSlug(value: string, fallback = 'project'): string {
  const clean = value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
  if (!clean) return fallback;
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean) ? (fallback || 'project') + '-' + clean : clean;
}

export function shortIdentity(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 12);
}

// SemVer 2.0.0: keep a real declared version, including pre-release and build
// metadata. Long or nonportable identifiers don't enter the path (still in source).
const number = '(?:0|[1-9][0-9]*)';
const pre = '(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
const versionPattern = new RegExp('^' + number + '\\.' + number + '\\.' + number +
  '(?:-' + pre + '(?:\\.' + pre + ')*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$');
export function declaredVersion(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 256 && versionPattern.test(value)
    && !/[\r\n]/.test(value) ? value : undefined;
}

/** Read only the root manifest of the already extracted, exact revision. No subprocess, tag lookup or inference. */
export async function readDeliveryIdentity(root: string): Promise<{ name?: string; version?: string }> {
  const path = join(root, 'package.json');
  try {
    const file = await openSingleFile(path,undefined,512*1024);
    let raw: string;
    try { raw = await file.readFile('utf8'); } finally { await file.close(); }
    const source: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!source || typeof source !== 'object' || Array.isArray(source)) return {};
    const value = source as { name?: unknown; version?: unknown };
    return {
      name: typeof value.name === 'string' && value.name.length <= 214 ? asciiSlug(value.name, '') || undefined : undefined,
      version: declaredVersion(value.version),
    };
  } catch { return {}; } // Missing/invalid package.json in a non-Node project is not a version declaration.
}

export function releaseLabel(revision: string, generation = 1, version?: string): string {
  const r = Number.isSafeInteger(generation) && generation > 0 ? generation : 1;
  const v = declaredVersion(version);
  return (v && v.length <= 48 ? 'v' + v + '-' : '') + 'r' + r + '-' + shortIdentity(revision);
}

export function validReleaseLabel(label: string, revision: string): boolean {
  const parts = /^(?:v(.+)-)?r([1-9][0-9]{0,15})-([a-f0-9]{12})(?:-([2-9]|[1-9][0-9]{1,2}|1000))?$/.exec(label);
  return !!parts && parts[3] === shortIdentity(revision) && !/[\r\n]/.test(label) && (!parts[1] || parts[1].length<=48 && !!declaredVersion(parts[1]));
}
