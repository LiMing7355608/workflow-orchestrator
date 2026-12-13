import { expect, test } from 'vitest';
import { compareRecordedBehavior, snakeBehaviorEvidence } from '../src/snake-behavior-comparison.js';

test('same fixed browser contract identifies the wall regression, not unrun checks', () => {
  const evidence = snakeBehaviorEvidence();
  expect(evidence.source).toBe('recorded-browser-run');
  expect(evidence.originalSnapshotSha256).not.toBe(evidence.controlSnapshotSha256);
  expect(evidence.rows.map(row => row.result)).toEqual(['unchanged', 'unchanged', 'regressed', 'unverified', 'unverified']);
  expect(evidence.rows[2]).toMatchObject({ expected: { over: true, score: '10' },
    original: { over: true, score: '10' }, control: { over: false, score: '10' } });
  expect(evidence.rows.slice(3).every(row => row.control === null)).toBe(true);
  expect(evidence.rows[2]?.original).not.toBe(evidence.rows[2]?.expected);
});

test('a changed expectation cannot retroactively mark the original observation as passed', () => {
  const recorded = { over: true, score: '10' };
  expect(compareRecordedBehavior({ over: true, score: '20' }, recorded, recorded)).toBe('original-failed');
});
