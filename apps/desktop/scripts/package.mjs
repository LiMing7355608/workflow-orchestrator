import { productionGraph, verifyProduction } from './production-graph.mjs';
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

/**
 * 打包，但绕开 `electron-forge`。
 *
 * 为什么不用 forge：它在启动时检查「用 pnpm 就必须 `node-linker=hoisted` 或
 * 显式配置 hoist-pattern」，而那个检查读的是 `pnpm config get`——pnpm 10 对
 * 没有显式写进配置树的项一律返回 `undefined`，哪怕 `.modules.yaml` 里
 * `nodeLinker: hoisted` 已经生效。直接调 forge 底层的 `@electron/packager`
 * 没有这层检查，产物是一样的（forge 就是它的封装）。
 *
 * macOS 额外使用系统 ditto 生成保留 .app 目录结构和符号链接的 ZIP。
 */

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, '..');
const appName = 'WorkflowOrchestrator';
const require = createRequire(import.meta.url);
const useRemoteChecksums = process.env.electron_use_remote_checksums ||
  process.env.npm_config_electron_use_remote_checksums;
const extraResources = ['server', 'web'].map((name) => join(desktopRoot, 'resources', name));
if (process.platform === 'win32') extraResources.push(
  join(desktopRoot, 'dist', 'launch-glyph.exe'),
  join(desktopRoot, 'dist', 'provider-key-protection.exe'),
  join(desktopRoot, 'branding', 'workflow-waveball-mono.ico'),
);

function restoreResourceLinks(source, destination) {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      restoreResourceLinks(from, to);
    } else if (entry.isSymbolicLink()) {
      unlinkSync(to);
      symlinkSync(readlinkSync(from), to);
    }
  }
}

const signing = process.platform === 'darwin' && process.env.MAC_RELEASE === '1';
const identity = process.env.MAC_SIGN_IDENTITY;
const profile = process.env.MAC_NOTARY_PROFILE;
if (signing && (!identity?.startsWith('Developer ID Application:') || !profile?.trim())) {
  throw new Error('MAC_RELEASE 需要 Developer ID Application 身份和钥匙串公证配置。');
}

const appPaths = await packager({
  dir: desktopRoot,
  out: join(desktopRoot, 'out'),
  name: appName,
  executableName: 'workflow-orchestrator',
  ...(process.platform === 'win32' && { icon: join(desktopRoot, 'branding', 'workflow-waveball-mono.ico') }),
  platform: process.platform,
  arch: process.arch,
  asar: true,
  // Match Electron's installer and verify the cache with its bundled release checksums.
  download: { checksums: useRemoteChecksums ? undefined : require('electron/checksums.json') },
  overwrite: true,
  // Seal the completed local bundle with an ad hoc signature before archiving.
  ...(process.platform === 'darwin' && {
    icon: join(desktopRoot, 'branding', 'workflow-waveball-mono.icns'),
    appBundleId: 'com.electron.workfloworchestrator',
    // Packager's copy can expand relative links to absolute build-machine paths.
    // Restore them inside the .app before codesign seals the resources.
    afterCopyExtraResources: [
      ({ buildPath }) => {
        const resources = join(buildPath, `${appName}.app`, 'Contents', 'Resources');
        for (const source of extraResources) {
          restoreResourceLinks(source, join(resources, basename(source)));
        }
      },
    ],
    osxSign: {
      identity: signing ? identity : '-',
      identityValidation: signing,
      preAutoEntitlements: false,
      // Local ad hoc signatures lack a Team ID for hardened runtime library validation.
      optionsForFile: () => ({ hardenedRuntime: signing }),
      continueOnError: false,
    },
  }),
  /**
   * server 与 web 必须留在 asar 外面。
   *
   * server 要作为独立 Node 进程被 spawn（`process.execPath <entry>`），asar 是
   * 只读虚拟归档，没有真实路径可指；web 由 server 用 `@fastify/static` 读，同理。
   */
  extraResource: extraResources,
  /**
   * 只保留运行时需要的东西。
   *
   * 默认会把整个包目录（含 src、scripts、resources、tsconfig）都塞进 asar。
   * 这些对运行没有用，但会让调试时 `app.asar` 里的内容看起来像源码仓库。
   */
  ignore: [
    /^\/src($|\/)/,
    /^\/scripts($|\/)/,
    /^\/branding($|\/)/,
    /^\/dist\/(?:launch-glyph|provider-key-protection)\.exe$/,
    /^\/resources($|\/)/,
    /^\/out($|\/)/,
    /^\/forge\.config\.ts$/,
    /^\/tsconfig\.json$/,
    /^\/\.npmrc$/,
    /^\/node_modules($|\/)/,
  ],
});

// Recheck the copied runtime, not just the source staging directory.
const graph = productionGraph(resolve(desktopRoot, '../..'));
for (const appPath of appPaths) {
  const resources = process.platform === 'darwin'
    ? join(appPath, appName + '.app', 'Contents', 'Resources')
    : join(appPath, 'resources');
  verifyProduction(graph, join(resources, 'server'));
}

if (process.platform === 'darwin') {
  for (const appPath of appPaths) {
    const bundle = join(appPath, `${appName}.app`);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
    if (signing) {
      const upload = join(appPath, 'notarization.zip');
      try {
        execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', bundle, upload]);
        execFileSync('/usr/bin/xcrun', ['notarytool', 'submit', upload, '--keychain-profile', profile, '--wait'],
          { stdio: 'inherit' });
        for (const action of ['staple', 'validate']) {
          execFileSync('/usr/bin/xcrun', ['stapler', action, bundle], { stdio: 'inherit' });
        }
        execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle]);
      } finally {
        rmSync(upload, { force: true });
      }
    }
    const archive = join(desktopRoot, 'out', `WorkflowOrchestrator-mac-${process.arch}${signing ? "-notarized" : ""}.zip`);
    const temporaryArchive = `${archive}.tmp`;
    try {
      execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', bundle, temporaryArchive], {
        stdio: 'inherit',
      });
      renameSync(temporaryArchive, archive);
      console.log(`[package] macOS ZIP: ${archive}`);
    } finally {
      rmSync(temporaryArchive, { force: true });
    }
  }
}

console.log('[package] 完成：');
for (const path of appPaths) {
  console.log(`  ${path}`);
}
