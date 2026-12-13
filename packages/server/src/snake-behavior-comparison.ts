// Evidence recorded by scripts/verify-snake-browser.mjs --control-pair against
// the pinned tcs2 ZIP. The synthetic fault changes only the in-memory game.js.
export const browserSnapshotSha256 = 'ea59058608e910b5b8024eea3b384f9c7cca728bf8a1d51cad3d050cec2f4d3b';
const controlSnapshotSha256 = '9e73824c05e7411d48392901fb1b8f5b9eeaaf12be489cd67a2cc59cf5a27b07';
export const browserChecks = ['开始时为 0 分且未结束', '吃到固定食物后得 10 分', '撞墙结束并保留分数',
  '结束后继续推进或按方向键不会改变分数', '重新开始后计分归零'] as const;

type Observation = { over: boolean; score: string };
const matches = (expected: Observation, observed: Observation) =>
  expected.over === observed.over && expected.score === observed.score;

export function compareRecordedBehavior(expected: Observation, original: Observation, control: Observation | null) {
  if (!matches(expected, original)) return 'original-failed';
  if (!control) return 'unverified';
  return matches(expected, control) ? 'unchanged' : 'regressed';
}

export function snakeBehaviorEvidence() {
  const expected: Observation[] = [{ over: false, score: '0' }, { over: false, score: '10' }, { over: true, score: '10' },
    { over: true, score: '10' }, { over: false, score: '0' }];
  // Historical Edge observations, stored independently of expected assertions.
  const original: Observation[] = [{ over: false, score: '0' }, { over: false, score: '10' }, { over: true, score: '10' },
    { over: true, score: '10' }, { over: false, score: '0' }];
  const control: Observation[] = [{ over: false, score: '0' }, { over: false, score: '10' }, { over: false, score: '10' }];
  return {
    profile: 'snake-browser-wall-v1',
    browser: 'Microsoft Edge',
    source: 'recorded-browser-run' as const,
    originalSnapshotSha256: browserSnapshotSha256,
    controlSnapshotSha256,
    rows: browserChecks.map((name, i) => ({
      name, expected: expected[i]!, original: original[i]!, control: control[i] ?? null,
      result: compareRecordedBehavior(expected[i]!, original[i]!, control[i] ?? null),
    })),
  };
}
