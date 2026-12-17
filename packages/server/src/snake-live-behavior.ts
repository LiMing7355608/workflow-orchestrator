import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { readFixedArchiveFiles } from './release-contract.js';
import { fingerprint, runBrowserPair } from './snake-browser-probe.mjs';
import type { ProbeResult } from './snake-browser-probe.mjs';
import { browserSnapshotSha256 } from './snake-behavior-comparison.js';

const paths = ['index.html', 'styles.css', 'main.js', 'game.js', 'renderer.js'];
const controlSnapshotSha256 = '9e73824c05e7411d48392901fb1b8f5b9eeaaf12be489cd67a2cc59cf5a27b07';
const wallCheck = 'shows game over at the wall and keeps the earned points';

export function classifyBrowserPair([original, control]: ProbeResult[], originalHash = browserSnapshotSha256,
  controlHash = controlSnapshotSha256): 'passed' | 'failed' | 'unavailable' {
  if (!original || original.variant !== 'original' || original.snapshotSha256 !== originalHash) return 'unavailable';
  if (original.status === 'failed') return 'failed';
  if (original.status !== 'passed' || original.checks.length !== 5 ||
    !original.checks.every(check => check.status === 'passed') || control?.variant !== 'intentionally-no-wall-end' ||
    control.snapshotSha256 !== controlHash || control.status !== 'failed' || control.checks.length !== 3 ||
    !control.checks.slice(0, 2).every(check => check.status === 'passed') ||
    control.checks[2]?.name !== wallCheck || control.checks[2].status !== 'failed') return 'unavailable';
  return 'passed';
}

export async function runFixedBrowserBehavior(bytes: Buffer) {
  const unavailable = () => ({ status: 'unavailable' as const, observations: [] as ProbeResult[] });
  if (!['win32', 'darwin'].includes(process.platform) || typeof WebSocket !== 'function') return unavailable();
  const systemDrive = process.env.SystemDrive ?? 'C:';
  const bases = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles,
    join(systemDrive + '/', 'Program Files (x86)'), join(systemDrive + '/', 'Program Files')];
  try {
    const entries = readFixedArchiveFiles(bytes, paths);
    // Verify exact allowlisted bytes again before the browser gets any content.
    if (fingerprint(entries) !== browserSnapshotSha256) return unavailable();
    const browsers = process.platform === 'darwin' ? [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ] : bases.flatMap(base => base && isAbsolute(base) ? [join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe')] : []);
    for (const browser of new Set(browsers)) {
      try { await access(browser, constants.X_OK); } catch { continue; }
      const observations = await runBrowserPair(browser, entries);
      return { status: classifyBrowserPair(observations), observations: observations.map(({ rule, variant, status, snapshotSha256, checks }) =>
        ({ rule, variant, status, snapshotSha256, checks })) };
    }
    return unavailable();
  } catch {
    return unavailable();
  }
}
