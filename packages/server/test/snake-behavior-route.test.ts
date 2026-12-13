import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { buildApp } from '../src/app.js';
import { SNAKE_ARCHIVE_RUN } from '../src/snake-archive-release.js';

test('only local requests reach the browser pilot; a missing archive cannot publish evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'behavior-route-'));
  try {
    const { app } = await buildApp({ logPath: join(root, 'events.jsonl'), catalog: [], logger: false });
    try {
      const url = '/api/runs/' + SNAKE_ARCHIVE_RUN + '/fixed-behavior-comparison?revision=old';
      const crossSite = await app.inject({ method: 'POST', url, payload: {},
        headers: { origin: 'https://external.example', 'sec-fetch-site': 'cross-site' } });
      expect(crossSite.statusCode).toBe(403);
      expect(crossSite.headers['cache-control']).toBe('no-store');
      const distant = await app.inject({ method: 'POST', url, payload: {}, remoteAddress: '192.0.2.10' });
      expect(distant.statusCode).toBe(403);
      const local = await app.inject({ method: 'POST', url, payload: {},
        headers: { origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'same-origin' } });
      expect(local.statusCode).toBe(404);
      expect(local.json()).not.toHaveProperty('status');
      expect((await app.inject(url)).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
