import { expect, test } from 'vitest';
import { classifyBrowserPair } from '../src/snake-live-behavior.js';
import { fingerprint, runBrowserPair } from '../src/snake-browser-probe.mjs';
import type { ProbeResult } from '../src/snake-browser-probe.mjs';

test('fresh original needs both five successful checks and the exact negative control', () => {
  const expected = { over: true, score: '10' };
  const good = { name: 'matched', expected, actual: expected, status: 'passed' as const };
  const bad = { name: 'shows game over at the wall and keeps the earned points',
    expected, actual: { ...expected, over: false }, status: 'failed' as const };
  const original: ProbeResult = { rule: 'snake-browser-wall-v1', variant: 'original', snapshotSha256: 'original',
    status: 'passed', checks: Array(5).fill(good) };
  const control: ProbeResult = { ...original, variant: 'intentionally-no-wall-end', snapshotSha256: 'control',
    status: 'failed', checks: [good, good, bad] };
  const classify = (...results: ProbeResult[]) => classifyBrowserPair(results, 'original', 'control');

  expect(classify(original, control)).toBe('passed');
  expect(classify(original)).toBe('unavailable');
  expect(classify(original, { ...control, status: 'unavailable' })).toBe('unavailable');
  expect(classify(original, { ...control, snapshotSha256: 'changed' })).toBe('unavailable');
  expect(classify(original, { ...control, checks: [good, good, { ...bad, name: 'unrelated' }] })).toBe('unavailable');
  expect(classify({ ...original, status: 'failed', checks: [bad] }, control)).toBe('failed');
});

const edge = process.env.WORKFLOW_TEST_EDGE;
test.skipIf(!edge)('isolated real Edge distinguishes a trusted test fixture from its mutated wall behavior', async () => {
  // Small repo-owned test page; neither customer artifacts nor user browser profiles are used.
  const files = new Map(Object.entries({
    'index.html': '<html><head></head><body><span id="score">0</span><p id="game-over" hidden>Over</p><button id="restart">Restart</button><script type="module" src="/main.js"></script></body></html>',
    'styles.css': 'body { color: black; }',
    'renderer.js': 'export const noop = () => {};',
    'main.js': [
      "import {step} from './game.js';",
      "const state={x:0, food:Math.floor(Math.random()*397)-207, status:'running', score:0};",
      "const render=()=>{document.querySelector('#score').textContent=state.score;document.querySelector('#game-over').hidden=state.status!=='over';};",
      "const loop=()=>{step(state);render();requestAnimationFrame(loop);};requestAnimationFrame(loop);",
      "document.querySelector('#restart').onclick=()=>{state.x=0;state.status='running';state.score=0;render();};document.body.dataset.ready='1';"
    ].join('\n'),
    'game.js': [
      "export function step(state) {",
      "  if (state.status === 'over') return state;",
      "  state.x++;",
      "  // 撞墙",
      "  if (state.x > 10) {",
      "    state.status = 'over';",
      "    return state;",
      "  }",
      "  if (state.x === state.food) state.score += 10;",
      "  return state;",
      "}"
    ].join('\n'),
  }).map(([name, code]) => [name, Buffer.from(code)]));
  const receipts = await runBrowserPair(edge!, files);
  expect(receipts.map(result => result.status), JSON.stringify(receipts)).toEqual(['passed', 'failed']);
  expect(receipts.map(result => result.checks.length)).toEqual([5, 3]);
  expect(receipts[1]?.checks.at(-1)?.actual).toEqual({ over: false, score: '10' });
  const faulty = new Map(files);
  faulty.set('game.js', Buffer.from(files.get('game.js')!.toString().replace("state.status = 'over';", "state.status = 'running';")));
  expect(classifyBrowserPair(receipts, fingerprint(files), fingerprint(faulty))).toBe('passed');
}, 25000);
