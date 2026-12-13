import { expect, it } from 'vitest';
import { rememberRunOrigin, runOrigin } from '../src/lib/run-record-return';

it('restores only the originating history entry and matching filters', () => {
  const search = '?status=paused';
  const origin = { search, query: 'search', sort: 'nodes' as const, runId: 'one', top: 180 };
  rememberRunOrigin('list', origin);
  expect(runOrigin('list', search)).toEqual(origin);
  expect(runOrigin('other', search)).toBeUndefined();
  expect(runOrigin('list', '?demo=1')).toBeUndefined();
  expect(runOrigin('list', '')).toBeUndefined();
  rememberRunOrigin('list', { ...origin, runId: 'two' });
  expect(runOrigin('list', search)?.runId).toBe('two');
  for (let i = 0; i < 8; i++) rememberRunOrigin('next' + i, origin);
  expect(runOrigin('list', search)).toBeUndefined();
});
