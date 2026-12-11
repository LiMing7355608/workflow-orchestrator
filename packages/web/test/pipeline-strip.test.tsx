import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { PipelineStrip } from '../src/components/home/PipelineStrip';

function render(runId?: string, hasPlan?: boolean) {
  return renderToStaticMarkup(<StaticRouter location="/"><PipelineStrip runId={runId} hasPlan={hasPlan} /></StaticRouter>);
}
describe('首页流程导览', () => {
  it('uses ordered navigation instead of the expandable cards', () => {
    const markup = render('run-example', true);
    expect(markup).toContain('aria-label="流程导览"');
    expect(markup.match(/<li>/g)).toHaveLength(4);
    expect(markup).not.toContain('<details');
    for (const view of ['plan','graph','monitor']) expect(markup).toContain(`href="/runs/run-example?view=${view}"`);
  });
  it('falls back to run records without pretending that an uncreated graph can be opened', () => {
    expect(render()).toContain('href="/runs"');
    expect(render('run-draft', false)).not.toMatch(/view=(plan|graph)/);
    expect(render('run-draft', false)).toContain('?view=monitor');
  });
});
