import { copyTree, copyProduction, productionGraph, verifyProduction } from './production-graph.mjs';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 把桌面应用要带走的产物铺到 `resources/` 下。
 *
 * 铺什么、为什么：
 *
 * - `resources/server/dist`：server 的构建产物。**依赖没有被打包进 dist**
 *   （tsup 只编自己的源码，`fastify` / `zod` 这些仍是外部 import），所以还得带
 *   node_modules，否则启动时第一句 import 就崩。
 * - `resources/server/node_modules`：从冻结安装按生产依赖图复制；server 私有版本放在 dist/node_modules。
 *   直接拷仓库根那份是不行的——里面有 devDependencies 和别的 workspace 包。
 * - `resources/web`：前端构建产物。server 用 `@fastify/static` 托管它。
 *
 * 不做的事：不装 Electron 本身、不签名、不做下载器。这个脚本只负责「让打出来的
 * 包能跑起来」。
 */

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, '..');
const repoRoot = resolve(desktopRoot, '../..');
const resources = join(desktopRoot, 'resources');

function log(message) {
  console.log(`[prepare-resources] ${message}`);
}

function fail(message) {
  console.error(`[prepare-resources] ${message}`);
  process.exit(1);
}

/** 1. 前置检查：server 与 web 必须先构建过。 */
const serverDist = join(repoRoot, 'packages/server/dist');
const webDist = join(repoRoot, 'packages/web/dist');
if (!existsSync(join(serverDist, 'main.js'))) {
  fail('缺少 packages/server/dist/main.js，先跑 pnpm -r build');
}
if (!existsSync(join(webDist, 'index.html'))) {
  fail('缺少 packages/web/dist/index.html，先跑 pnpm -r build');
}

const graph = productionGraph(repoRoot);
rmSync(resources, { recursive: true, force: true });
mkdirSync(resources, { recursive: true });

const targetServer = join(resources, 'server');
log('复制冻结的生产依赖…');
copyTree(serverDist, join(targetServer, 'dist'));
copyProduction(graph, targetServer);

// Only ship the public files verified by the replay server, never local demo outputs.
const { openPortableArchive } = await import(new URL('../../../packages/server/dist/portable-demo.js', import.meta.url));
const archive = await openPortableArchive(join(repoRoot, 'demo-projects', 'smart-library-os'));
const destination = join(targetServer, 'demo-projects', 'smart-library-os');
mkdirSync(destination, { recursive: true });
writeFileSync(join(destination, 'manifest.json'), readFileSync(join(archive.root, 'manifest.json')));
for (const path of archive.files.keys()) {
  const bytes = await archive.get(path);
  const target = join(destination, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}
log('智慧图书馆已核验并打包 ' + archive.files.size + ' 个文件');
const stagedPkg = JSON.parse(readFileSync(join(repoRoot, 'packages/server/package.json'), 'utf8'));
writeFileSync(
  join(targetServer, 'package.json'),
  `${JSON.stringify(
    {
      name: stagedPkg.name,
      version: stagedPkg.version,
      // 没有这行，`node <dir>` 找不到入口；Electron 那边是显式指 dist/main.js，
      // 但留一个正确的 main 让人能直接 `node resources/server` 排查
      main: 'dist/main.js',
      type: stagedPkg.type ?? 'module',
    },
    null,
    2,
  )}\n`,
  'utf8',
);

/** 3. 前端产物。 */
log('拷贝 web');
copyTree(webDist, join(resources, 'web'));
verifyProduction(graph, targetServer);

const size = (dir) => {
  let total = 0;
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        total += statSync(full).size;
      }
    }
  };
  walk(dir);
  return total;
};

log(`完成。server ${(size(targetServer) / 1024 / 1024).toFixed(1)} MB，web ${(size(join(resources, 'web')) / 1024 / 1024).toFixed(1)} MB`);
