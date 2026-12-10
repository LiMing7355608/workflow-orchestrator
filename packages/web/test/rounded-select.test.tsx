import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RoundedSelect } from '../src/components/ui/RoundedSelect';

describe('rounded selector', () => {
  it('retains native select semantics, caller sizing, label, value and disabled options', () => {
    const html = renderToStaticMarkup(<RoundedSelect aria-label="会议状态" className="studio-control"
      name="status" value="closed" onChange={() => undefined}>
      <option value="">全部</option><option value="closed">已完成</option><option disabled value="n/a">不可选</option>
    </RoundedSelect>);
    expect(html).toMatch(/^<select /);
    expect(html).toContain('studio-rounded-select studio-control');
    expect(html).toContain('aria-label="会议状态"');
    expect(html).toContain('name="status"');
    expect(html).toMatch(/<option value="closed" selected="">已完成/);
    expect(html).toMatch(/<option disabled="" value="n\/a">/);
  });

  it('keeps native disabled and label-for support without a second focus target', () => {
    const html = renderToStaticMarkup(<label htmlFor="model">模型<RoundedSelect id="model" disabled><option>无</option></RoundedSelect></label>);
    expect(html).toContain('for="model"');
    expect(html).toContain('id="model" disabled=""');
    expect(html).not.toContain('tabindex');
    expect(html).not.toContain('button');
  });
});
