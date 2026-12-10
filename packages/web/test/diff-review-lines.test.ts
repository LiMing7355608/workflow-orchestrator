import { describe, expect, it } from 'vitest';
import { parseDiffLines } from '../src/components/run/DiffReviewLines';

describe('reviewable unified diff lines', () => {
  it('shows independent old and new numbers while using the physical index for the API', () => {
    const patch = 'diff --git a/a.js b/a.js\r\n--- a/a.js\r\n+++ b/a.js\r\n@@ -8,2 +10,3 @@\r\n same\r\n-old\r\n+new\r\n++++literal\r\n\\ No newline at end of file\r\n';
    expect(parseDiffLines(patch).map(row => [row.index, row.kind, row.oldLine, row.newLine])).toEqual([
      [0, 'meta', undefined, undefined], [1, 'meta', undefined, undefined], [2, 'meta', undefined, undefined],
      [3, 'meta', undefined, undefined], [4, 'context', 8, 10], [5, 'remove', 9, undefined],
      [6, 'add', undefined, 11], [7, 'add', undefined, 12], [8, 'meta', undefined, undefined], [9, 'meta', undefined, undefined],
    ]);
  });

  it('handles insertions and removals with zero length and leaves metadata unnumbered', () => {
    const patch = '@@ -0,0 +1 @@\n+first\n--- a/b\n+++ /dev/null\n@@ -3 +0,0 @@\n-last\n';
    const rows = parseDiffLines(patch);
    expect(rows[1]).toMatchObject({ kind: 'add', newLine: 1 });
    expect(rows[2]).toMatchObject({ kind: 'meta' });
    expect(rows[5]).toMatchObject({ kind: 'remove', oldLine: 3 });
    expect(parseDiffLines('')).toEqual([]);
  });
});
