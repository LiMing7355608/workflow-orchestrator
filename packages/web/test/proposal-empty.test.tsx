import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { ProposalEmpty } from '../src/pages/ProposalCenterPage';

function render(filtered: boolean) {
  return renderToStaticMarkup(<StaticRouter location="/proposals"><ProposalEmpty filtered={filtered} onClear={() => {}} /></StaticRouter>);
}
it('routes a truly empty collection to meeting collaboration', () => {
  const page = render(false);
  expect(page).toContain('href="/meetings"');
  expect(page).toContain('会议产生提案后');
  expect(page).not.toContain('清除筛选');
});
it('shows a reset button rather than a misleading meeting link when filters hide results', () => {
  const page = render(true);
  expect(page).toContain('<button');
  expect(page).toContain('清除筛选');
  expect(page).not.toContain('href="/meetings"');
});
