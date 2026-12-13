import { isAbsolute } from 'node:path';
import { realpath } from 'node:fs/promises';
import { snapshot, runBrowserPair } from '../packages/server/src/snake-browser-probe.mjs';

const rule = 'snake-browser-wall-v1';

try {
  const [input, browser, flag, ...extra] = process.argv.slice(2);
  if (!input || !browser || !isAbsolute(browser) || extra.length || (flag && flag !== '--control-pair')) {
    throw new Error('Usage: node scripts/verify-snake-browser.mjs <trusted extracted project> <absolute Chrome/Edge executable> [--control-pair]');
  }
  if (typeof WebSocket !== 'function') throw new Error('The browser verifier requires Node.js 22 or later');
  const entries = await snapshot(await realpath(input));
  const receipts = await runBrowserPair(browser, entries, !!flag);
  const [original] = receipts;
  console.log(JSON.stringify(receipts, null, 2));
  process.exitCode = receipts.some(x => x.status === 'unavailable') ? 2 :
    original.status !== 'passed' || (flag && (receipts[1].status !== 'failed' ||
      receipts[1].checks.at(-1)?.name !== 'shows game over at the wall and keeps the earned points')) ? 1 : 0;
} catch (error) {
  console.error(JSON.stringify({ rule, status: 'unavailable', reason: error.message }));
  process.exitCode = 2;
}
