import { productionGraph, verifyProduction } from '../apps/desktop/scripts/production-graph.mjs';
// Compare the packaged runtime with the current build, including lazy-loaded views.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const desktop = join(root, 'apps/desktop');
const require = createRequire(join(desktop, 'package.json'));
const { extractFile } = createRequire(require.resolve('@electron/packager'))('@electron/asar');
if (!process.argv[2]) throw new Error('Specify the packaged application directory.');
const resources = resolve(process.argv[2], 'resources');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
let count = 0;

function compare(name, source, actual) {
  if (sha(readFileSync(source)) !== sha(actual)) throw new Error('桌面资源与构建不一致 · ' + name);
  count++;
}

for (const name of ['main.js', 'preload.js']) {
  compare(name, join(desktop, 'dist', name), extractFile(join(resources, 'app.asar'), 'dist/' + name));
}
for (const [name, target] of [
  ['web', 'web'], ['server', 'server/dist'],
  ['core', 'server/node_modules/@orchestrator/core/dist'],
  ['planner', 'server/node_modules/@orchestrator/planner/dist'],
]) {
  const source = join(root, 'packages', name, 'dist');
  const packaged = join(resources, target);
  function runtimeFiles(directory) {
    return readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter(item => item.isFile() && (name === 'web' || item.name.endsWith('.js')))
      .map(item => join(item.parentPath ?? item.path, item.name).slice(directory.length + 1))
      .filter(file => !file.startsWith('node_modules' + sep)).sort();
  }
  const files = runtimeFiles(source);
  if (!files.length || JSON.stringify(files) !== JSON.stringify(runtimeFiles(packaged))) {
    throw new Error('桌面文件清单不一致，请重新构建 · ' + name);
  }
  for (const file of files) compare(name + '/' + file, join(source, file), readFileSync(join(packaged, file)));
}
verifyProduction(productionGraph(root), join(resources, 'server'));
compare('workflow-waveball-mono.ico', join(desktop, 'branding/workflow-waveball-mono.ico'),
  readFileSync(join(resources, 'workflow-waveball-mono.ico')));
compare('launch-glyph.exe', join(desktop, 'dist', 'launch-glyph.exe'),
  readFileSync(join(resources, 'launch-glyph.exe')));
compare('provider-key-protection.exe', join(desktop, 'dist', 'provider-key-protection.exe'),
  readFileSync(join(resources, 'provider-key-protection.exe')));
console.log('桌面资源核对通过 · ' + count + ' 个文件');
