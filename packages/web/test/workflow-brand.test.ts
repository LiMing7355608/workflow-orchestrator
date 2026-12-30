import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { workflowMarkSvg, workflowShellMarkSvg } from '../src/lib/workflow-brand';

describe('monochrome waveball mascot', () => {
  it('keeps its round eyes and small smile without a backing tile or colored accents', () => {
    for (const svg of [workflowMarkSvg, workflowShellMarkSvg]) {
      // The scalloped crown and wavy base, not just a monochrome face.
      expect(svg).toContain('M10 41 C6 38 6 32 9 28 C7 22 11 17 16 16');
      expect(svg).toContain('M8 42 C14 42 16 50 22 50');
      expect(svg).toContain('fill="none"');
      expect(svg).not.toContain('<rect');
      expect(svg).not.toContain('<ellipse');
      expect(svg).toContain('cx="23" cy="29.5" r="2.15"');
      expect(svg).toContain('cx="41" cy="29.5" r="2.15"');
      expect(svg).toContain('M29.6 35 Q32 37.8 34.4 35');
    }
    expect(workflowMarkSvg).not.toContain('#ffffff');
    expect(workflowShellMarkSvg).toContain('#ffffff');
    expect(readFileSync(new URL('../public/workflow-icon.svg', import.meta.url), 'utf8').trim()).toBe(workflowShellMarkSvg);
  });
});
