import { defineConfig } from 'vitest/config';

// These suites create real Git worktrees and restart servers. On Windows,
// high process fan-out starves the short meeting and cancellation checks.
export default defineConfig({
  test: process.platform === 'win32' ? { minWorkers: 1, maxWorkers: 3 } : {},
});
