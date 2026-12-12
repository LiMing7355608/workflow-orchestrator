import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { parse } from 'yaml';

const manifest = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const inside = (base, path) => {
  const part = relative(base, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
};

// Look up package directories, not package.json exports (often private).
function lookup(base, parent, name) {
  if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) || name === '..' || name === '.') {
    throw new Error('非法包名: ' + name);
  }
  for (const path of createRequire(join(parent, 'index.js')).resolve.paths(name) ?? []) {
    const candidate = join(path, name);
    if (!inside(base, candidate) || !existsSync(join(candidate, 'package.json'))) continue;
    const real = realpathSync(candidate);
    if (!inside(base, real)) throw new Error('依赖越界: ' + candidate);
    return real;
  }
}

// Mirror hoisted Node resolution. Server-local dependencies live directly
// beside main.js, one level nearer than the shared tree (notably Zod 3/4).
export function productionGraph(repo) {
  const root = realpathSync(repo);
  const server = join(root, 'packages/server');
  const { importers, snapshots } = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'));
  const packages = new Map();
  const edges = [];
  const seen = new Set();
  const workspaces = ['core', 'planner'].map(name => join(root, 'packages', name));
  function destination(dir) {
    if (inside(join(root, 'node_modules'), dir)) return relative(root, dir);
    if (inside(join(server, 'node_modules'), dir)) return join('dist', relative(server, dir));
    for (const workspace of workspaces) {
      if (inside(workspace, dir)) return join('node_modules/@orchestrator', basename(workspace), relative(workspace, dir));
    }
    throw new Error('无法映射生产依赖: ' + dir);
  }

  function visit(source, path, key, graph) {
    if (!graph) throw new Error('缺少锁定快照: ' + key);
    if (seen.has(source + ':' + key)) return;
    seen.add(source + ':' + key);
    for (const [name, spec] of Object.entries({ ...graph.dependencies, ...graph.optionalDependencies })) {
      const dir = lookup(root, source, name);
      if (!dir && graph.optionalDependencies?.[name]) continue;
      if (!dir) throw new Error('缺少生产依赖: ' + name);
      const pkg = manifest(dir);
      const version = spec.version ?? spec;
      const workspace = workspaces.includes(dir);
      if (pkg.name !== name || (workspace ? version !== 'link:../' + basename(dir) : pkg.version !== version.split('(')[0])) {
        throw new Error('依赖与冻结锁不一致: ' + name + ' ' + pkg.version + ' / ' + version);
      }
      const target = destination(dir);
      packages.set(target, { dir, workspace, name, version: pkg.version });
      edges.push({ parent: path, name, target });
      const id = workspace ? 'packages/' + basename(dir) : name + '@' + version;
      visit(dir, target, id, workspace ? importers[id] : snapshots[id]);
    }
  }
  visit(server, 'dist', 'packages/server', importers['packages/server']);
  const imports = Object.keys(manifest(server).dependencies).sort();
  if (JSON.stringify(imports) !== JSON.stringify(Object.keys(importers['packages/server'].dependencies).sort())) {
    throw new Error('server 依赖声明与锁不一致');
  }
  return { packages, edges, imports };
}

export function copyTree(from, to) {
  cpSync(from, to, {
    recursive: true,
    filter(source) {
      if (basename(source) === 'node_modules') return false;
      if (lstatSync(source).isSymbolicLink()) throw new Error('不允许打包符号链接: ' + source);
      return true;
    },
  });
}

export function copyProduction(graph, server) {
  for (const [path, { dir, workspace }] of graph.packages) {
    const to = join(server, path);
    if (workspace) {
      mkdirSync(to, { recursive: true });
      copyTree(join(dir, 'package.json'), join(to, 'package.json'));
      copyTree(join(dir, 'dist'), join(to, 'dist'));
    } else {
      copyTree(dir, to);
    }
  }
}

// Resolve the import condition from the same directory as the real ESM entry.
// require.resolve would select CJS and reject import-only workspace exports.
export function verifyProduction(graph, server) {
  const root = realpathSync(server);
  for (const [path, expected] of graph.packages) {
    const dir = join(root, path);
    if (realpathSync(dir) !== dir) throw new Error('非独立依赖: ' + path);
    const pkg = manifest(dir);
    if (pkg.name !== expected.name || pkg.version !== expected.version) throw new Error('依赖版本错误: ' + path);
  }
  for (const { parent, name, target } of graph.edges) {
    if (lookup(root, join(root, parent), name) !== join(root, target)) throw new Error('依赖路径错误: ' + name);
  }
  const probe = [
    "import { fileURLToPath } from 'node:url';",
    "console.log(JSON.stringify(process.argv.slice(1).map(name => fileURLToPath(import.meta.resolve(name)))));",
  ].join('\n');
  const files = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', probe, ...graph.imports],
    { cwd: join(root, 'dist'), encoding: 'utf8' }));
  for (const [i, file] of files.entries()) {
    const name = graph.imports[i];
    const target = graph.edges.find(edge => edge.parent === 'dist' && edge.name === name).target;
    if (!inside(join(root, target), realpathSync(file))) throw new Error('服务入口借用外部依赖: ' + name);
  }
  console.log('[desktop] 冻结依赖核验通过:', graph.packages.size, '个包，', graph.edges.length, '条依赖，', graph.imports.length, '个 ESM 入口');
}
