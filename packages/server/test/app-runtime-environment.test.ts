import { chmod, symlink, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { inspectNode, inspectPython } from '../src/app-runtime-environment.js';

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});
const exe = (name: string) => name + (process.platform === 'win32' ? '.exe' : '');
async function installed(dir: string, name: string, npm = false) {
  // Windows CI can expose TEMP using an 8.3 alias; match the real paths seen by the probe.
  root ??= await realpath(await mkdtemp(join(tmpdir(), 'preview-tool-inventory-')));
  const file = join(root, dir, exe(name));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, '');
  await chmod(file, 0o755);
  if (npm) {
    const entry = join(dirname(file), 'node_modules/npm/bin/npm-cli.js');
    await mkdir(dirname(entry), { recursive: true });
    await writeFile(entry, '');
  }
  return realpath(file);
}

it('chooses a compatible local Node/npm pair rather than the first PATH binary', async () => {
  const old = await installed('old', 'node', true);
  const mismatched = await installed('mismatched', 'node', true);
  const correct = await installed('correct', 'node', true);
  const probe = async (path: string, args: string[]) =>
    args.length === 1 ? path === old ? 'v20.8.0' : 'v24.18.0' : path === mismatched ? '8.19.4' : '11.6.2';
  const { tools, node, npm } = await inspectNode({ node: ['^20.19.0 || >=22.12.0'], npm: [], lockVersion: 3 },
    { PATH: [old, mismatched, correct].map(dirname).join(delimiter) }, probe);
  expect(node).toBe(correct);
  expect(npm.replaceAll('\\', '/')).toContain('/correct/node_modules/npm/bin/npm-cli.js');
  expect(tools).toMatchObject([
    { id: 'node', status: 'ready', version: '24.18.0' },
    { id: 'npm', status: 'ready', version: '11.6.2' },
  ]);
  expect(JSON.stringify(tools)).not.toContain(root);
});

it('distinguishes incompatible npm, invalid ranges, and failed version probes', async () => {
  const bin = await installed('bad-npm', 'node', true);
  const env = { PATH: dirname(bin) };
  const probe = async (path: string, args: string[]) => path !== bin ? undefined : args.length === 1 ? 'v24.18.0' : '8.19.4';
  const incompatible = await inspectNode({ node: [], npm: [], lockVersion: 3 }, env, probe);
  expect(incompatible.node).toBe('');
  expect(incompatible.tools).toMatchObject([{ status: 'ready' }, { status: 'incompatible', version: '8.19.4' }]);
  expect((await inspectNode({ node: ['wrong range ?'], npm: [] }, env, probe)).invalidRange).toBe(true);
  const broken = await inspectNode({ node: [], npm: [] }, env, async () => undefined);
  expect(broken.tools).toMatchObject([{ status: 'incompatible' }, { status: 'missing' }]);
});

it('skips Python installs without venv or ensurepip and requires a probed interpreter', async () => {
  const wrong = await installed('first', 'python');
  const good = await installed('second', 'python');
  const seen: string[][] = [];
  const discovered = await inspectPython({ PATH: [wrong, good].map(dirname).join(delimiter) },
    async (path, args) => { seen.push(args); return path === wrong ? '3.12.8\nmissing' : path === good ? '3.11.9\nready' : undefined; });
  expect(discovered.python).toBe(good);
  expect(discovered.tool).toMatchObject({ id: 'python', status: 'ready', version: '3.11.9' });
  expect(seen.every(args => args.slice(0, 3).join(' ') === '-I -S -c')).toBe(true);
  expect(JSON.stringify(discovered.tool)).not.toContain(root);
});

it.runIf(process.platform === 'darwin')('resolves Homebrew npm outside the Node keg', async () => {
  const node = await installed('中文 目录/Cellar/node/26/bin', 'node');
  const cli = join(root!, 'lib/node_modules/npm/bin/npm-cli.js');
  await mkdir(dirname(cli), { recursive: true });
  await writeFile(cli, '');
  await symlink(cli, join(dirname(node), 'npm'));
  const result = await inspectNode({ node: [], npm: [] }, { PATH: dirname(node) },
    async (path, args) => path !== node ? undefined : args.length === 1 ? 'v26.11.1' : '11.6.2');
  expect(result.npm).toBe(cli);
});
