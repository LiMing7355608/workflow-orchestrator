import { describe, expect, it } from 'vitest';
import { monitorRoutePath } from '../src/components/monitor/MonitorConnections';

describe('monitor route geometry', () => {
  it('connects same-row ports without a bend or endpoint drift', () => {
    expect(monitorRoutePath(20, 30, 70, 30)).toBe('M20 30 C37 30 53 30 70 30');
  });

  it.each([186, -186])('keeps forward handles even across a tall offset (%s)', (y) => {
    const d = monitorRoutePath(20.12, 30, 39.99, y);
    const [x, startY, handle1, tangentA, handle2, tangentB, end, endY] =
      d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    expect([x, startY, end, endY]).toEqual([20, 30, 40, y]);
    expect(tangentA).toBe(startY);
    expect(tangentB).toBe(endY);
    expect(handle1).toBeGreaterThan(x!);
    expect(handle2).toBeGreaterThanOrEqual(handle1!);
    expect(end).toBeGreaterThan(handle2!);
  });
});
