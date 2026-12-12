import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyProduction, productionGraph, verifyProduction } from './production-graph.mjs';

function fixture(t) {
  const repo = mkdtempSync(join(tmpdir(), 'desktop-lock-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  function pkg(path, name, version, extra) {
    const dir = join(repo, path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version, exports: { import: './index.js' }, ...extra }));
    writeFileSync(join(dir, 'index.js'), 'export default 1;');
  }
  pkg('packages/server', 'server', '1', { dependencies: { sdk: '*', zod: '*' } });
  pkg('packages/server/node_modules/zod', 'zod', '3.0.0');
  pkg('node_modules/sdk', 'sdk', '1.0.0', { peerDependencies: { 'types-only': '*' } });
  pkg('node_modules/zod', 'zod', '4.0.0');
  pkg('node_modules/unrelated', 'unrelated', '1');
  writeFileSync(join(repo, 'pnpm-lock.yaml'), JSON.stringify({
    importers: { 'packages/server': { dependencies: { sdk: { version: '1.0.0' }, zod: { version: '3.0.0' } } } },
    snapshots: {
      'sdk@1.0.0': { dependencies: { zod: '4.0.0' }, optionalDependencies: { absent: '2.0.0' } },
      'zod@3.0.0': {}, 'zod@4.0.0': {},
    },
  }));
  const graph = productionGraph(repo);
  const server = join(repo, 'out/server');
  copyProduction(graph, server);
  return { repo, server, graph, pkg };
}

test('入口与 SDK 保留各自冻结版本，不打包无关依赖', t => {
  const { graph, server } = fixture(t);
  assert.equal(graph.packages.size, 3);
  assert.equal(existsSync(join(server, 'node_modules/unrelated')), false);
  verifyProduction(graph, server);
});

test('拒绝冻结安装或交付树中的版本漂移', t => {
  const { graph, repo, server, pkg } = fixture(t);
  pkg('node_modules/sdk', 'sdk', '1.1.0');
  assert.throws(() => productionGraph(repo), /冻结锁/);
  pkg('out/server/node_modules/zod', 'zod', '3.0.0');
  assert.throws(() => verifyProduction(graph, server), /依赖版本错误/);
});

test('外部仓库即使有同版本 SDK，也不能补齐缺失入口', t => {
  const { graph, server } = fixture(t);
  rmSync(join(server, 'node_modules/sdk/index.js'));
  assert.throws(() => verifyProduction(graph, server), /ENOENT|外部依赖/);
});

test('拒绝把包外目录链接当作自包含依赖', t => {
  const { repo, graph, server } = fixture(t);
  const sdk = join(server, 'node_modules/sdk');
  rmSync(sdk, { recursive: true });
  symlinkSync(join(repo, 'node_modules/sdk'), sdk, 'junction');
  assert.throws(() => verifyProduction(graph, server), /非独立依赖/);
});
