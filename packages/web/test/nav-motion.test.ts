import { describe, expect, it, vi } from 'vitest';
import { moveNavigationMarker } from '../src/components/layout/nav-motion';

function marker(left: number, top: number, width = 3) {
  return { getBoundingClientRect: vi.fn(() => ({ left, top, width })), animate: vi.fn() };
}

describe('shell navigation marker', () => {
  it('moves the single marker on desktop and phone without changing the link layout', () => {
    for (const [dx, dy] of [[0, 66], [56, 0]]) {
      const from = marker(dx, dy), to = marker(0, 0);
      moveNavigationMarker(from as unknown as HTMLElement, to as unknown as HTMLElement, false);
      expect(to.animate.mock.calls[0]?.[0]).toEqual([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }]);
      expect(from.animate).not.toHaveBeenCalled();
    }
  });
  it('performs no layout read for unchanged selections, initial navigation or reduced motion', () => {
    const from = marker(0, 0), to = marker(20, 0);
    const a = from as unknown as HTMLElement, b = to as unknown as HTMLElement;
    moveNavigationMarker(a, a, false);
    moveNavigationMarker(null, b, false);
    moveNavigationMarker(a, b, true);
    expect(from.getBoundingClientRect).not.toHaveBeenCalled();
    expect(to.getBoundingClientRect).not.toHaveBeenCalled();
  });
});
