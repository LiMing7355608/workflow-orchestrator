import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const sourceRoots = [
  join(repo, 'packages', 'server', 'src'),
  join(repo, 'packages', 'web', 'src'),
  join(repo, 'packages', 'core', 'src'),
  join(repo, 'packages', 'planner', 'src'),
];
const builtRoots = [
  join(repo, 'packages', 'server', 'dist'),
  join(repo, 'apps', 'desktop', 'resources', 'server', 'dist'),
  join(repo, 'apps', 'desktop', 'resources', 'web'),
  join(repo, 'apps', 'desktop', 'out', 'WorkflowOrchestrator-win32-x64', 'resources', 'server', 'dist'),
  join(repo, 'apps', 'desktop', 'out', 'WorkflowOrchestrator-win32-x64', 'resources', 'web'),
];
const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.json']);

async function sourceFiles(root: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) result.push(...await sourceFiles(path));
    else if (sourceExtensions.has(entry.name.slice(entry.name.lastIndexOf('.')))) result.push(path);
  }
  return result;
}

describe('UTF-8 source integrity', () => {
  it('does not ship literal replacement characters in source strings', async () => {
    const offenders: string[] = [];
    for (const root of sourceRoots) {
      for (const path of await sourceFiles(root)) {
        const text = await readFile(path, 'utf8');
        if (text.includes('\uFFFD')) offenders.push(path);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('does not ship literal replacement characters in JavaScript/HTML/CSS bundles', async () => {
    const offenders: string[] = [];
    for (const root of builtRoots) {
      try {
        for (const path of await sourceFiles(root)) {
          if (!/\.(?:js|mjs|html|css|json|map)$/.test(path)) continue;
          const text = await readFile(path, 'utf8');
          if (text.includes('\uFFFD')) offenders.push(path);
        }
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    expect(offenders).toEqual([]);
  });
});
