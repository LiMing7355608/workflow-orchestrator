import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { inspectPullChecks, parsePullUrl, registerGithubChecks } from '../src/github-checks';

const url = 'https://github.com/owner/project/pull/25';
const sha = 'ab'.repeat(20);
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const mockGithub = () => vi.fn<typeof fetch>(async (input, init) => {
  expect(init?.method).toBe('GET');
  expect(init?.redirect).toBe('error');
  const endpoint = new URL(String(input));
  expect(endpoint.hostname).toBe('api.github.com');
  if (endpoint.pathname === '/repos/owner/project/pulls/25') {
    return response({ state: 'open', merged: false, head: { sha, repo: { full_name: 'fork/project' } } });
  }
  expect(endpoint.pathname).toContain('/repos/fork/project/commits/' + sha + '/');
  if (endpoint.pathname.endsWith('/check-runs')) return response({
    total_count: 3, check_runs: [
      { id: 1, name: 'Windows', status: 'completed', conclusion: 'failure', details_url: 'https://ignored.invalid/' },
      { id: 2, name: 'Ubuntu', status: 'completed', conclusion: 'success' },
      { id: 3, name: 'macOS', status: 'in_progress', conclusion: null },
    ],
  });
  return response({ total_count: 1, statuses: [{ id: 1, context: 'external CI', state: 'error' }] });
});

describe('GitHub PR check snapshot', () => {
  it('accepts only the dedicated HTTPS GitHub PR URL and removes UI fragments', () => {
    expect(parsePullUrl(url + '/checks#job')).toEqual({ repository: 'owner/project', number: 25, url });
    for (const value of ['https://github.com.invalid/org/repo/pull/1', 'http://github.com/org/repo/pull/25',
      'https://token@github.com/org/repo/pull/3', 'https://github.com/owner/../pull/25',
      'https://github.com/owner/project/pull/0', url + '/unexpected']) expect(parsePullUrl(value)).toBeUndefined();
  });

  it('reads the exact PR head on the fork, with no remote text, logs or links stored for the agent', async () => {
    const request = mockGithub();
    const result = await inspectPullChecks(parsePullUrl(url)!, request);
    expect(result).toMatchObject({ state: 'open', headSha: sha, partial: false });
    expect(result.checks.map(({ name, state }) => [name, state])).toEqual([
      ['Windows', 'failed'], ['Ubuntu', 'passed'], ['macOS', 'pending'], ['external CI', 'failed'],
    ]);
    expect(result.checks[0]).not.toHaveProperty('details_url');
  });

  it('makes partial data explicit and does not report it as all clear', async () => {
    const normal = mockGithub();
    const result = await inspectPullChecks(parsePullUrl(url)!, (input, init) =>
      String(input).includes('/status?') ? Promise.resolve(response({}, 403)) : normal(input, init));
    expect(result.partial).toBe(true);
    expect(result.checks).toHaveLength(3);
  });

  it('rejects invalid URLs before any network call and reports private or missing PRs', async () => {
    const app = Fastify();
    const request = vi.fn<typeof fetch>(async () => response({}, 404));
    registerGithubChecks(app, request);
    try {
      const invalid = await app.inject('/api/github/pr-checks?url=' + encodeURIComponent('http://127.0.0.1/pr'));
      expect(invalid.statusCode).toBe(400);
      expect(request).not.toHaveBeenCalled();
      const missing = await app.inject('/api/github/pr-checks?url=' + encodeURIComponent(url));
      expect(missing.statusCode).toBe(404);
      expect(missing.json().error).toBe('github_checks_unavailable');
    } finally { await app.close(); }
  });
});
