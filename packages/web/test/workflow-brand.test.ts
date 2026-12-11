import { describe, expect, it } from 'vitest';
import { workflowMarkSvg, workflowShellMarkSvg } from '../src/lib/workflow-brand';

describe('monochrome waveball mascot', () => {
  it('keeps its round eyes and small smile without a backing tile or colored accents', () => {
    for (const svg of [workflowMarkSvg, workflowShellMarkSvg]) {
      expect(svg).toContain('fill="none"');
      expect(svg).not.toContain('<rect');
      expect(svg).not.toContain('<ellipse');
      expect(svg).toContain('cx="23" cy="29.5" r="2.15"');
      expect(svg).toContain('cx="41" cy="29.5" r="2.15"');
      expect(svg).toContain('M29.6 35 Q32 37.8 34.4 35');
    }
    expect(workflowMarkSvg).not.toContain('#ffffff');
    expect(workflowShellMarkSvg).toContain('#ffffff');
  });
});
