import { describe, expect, it } from 'vitest';
import { workflowMarkSvg, workflowShellMarkSvg } from '../src/lib/workflow-brand';

describe('Lop mascot', () => {
  it('keeps its round eyes and small smile without a backing tile', () => {
    for (const svg of [workflowMarkSvg, workflowShellMarkSvg]) {
      expect(svg).toContain('fill="none"');
      expect(svg).not.toContain('<rect');
      expect(svg).not.toContain('<ellipse');
      expect(svg).toContain('cx="23" cy="36" r="3"');
      expect(svg).toContain('cx="41" cy="36" r="3"');
      expect(svg).toContain('M29 41Q32 44 35 41');
    }
    expect(workflowMarkSvg).toBe(workflowShellMarkSvg);
    expect(workflowMarkSvg).toContain('stroke="#161616"');
    expect(workflowShellMarkSvg).toContain('#ffffff');
  });
});
