import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { HttpModelRunner, ModelProviders } from '../src/model-providers.js';
import type { ProviderKeyProtector } from '../src/provider-key-protector.js';

const sample = {
  id: 'provider-11000000-0000-0000-0000-000000000000',
  label: 'Fixture', protocol: 'openai' as const,
  baseUrl: 'https://example.test/v1', model: 'fixture',
};
const secret = 'synthetic-fixture-key';
function fixtureProtector(): ProviderKeyProtector {
  const account = randomBytes(32);
  return {
    async seal(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', account, iv);
      const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
    },
    async open(text) {
      const bytes = Buffer.from(text, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', account, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
    },
  };
}

it('atomically migrates and reloads a desktop key; no API ciphertext or key copy; only matching endpoint uses it', async () => {
  const data = await mkdtemp(join(tmpdir(), 'provider-protection-'));
  const config = join(data, 'model-providers.json');
  const protector = fixtureProtector();
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: [] })));
  await writeFile(config, JSON.stringify([{ ...sample, apiKey: secret }]));
  const context = await buildApp({ logPath: join(data, 'events.jsonl'), providerKeyProtector: protector, catalog: [], logger: false });
  try {
    const { app } = context;
    const original = await readFile(config, 'utf8');
    const [{ protectedApiKey }] = JSON.parse(original);
    expect(original).not.toContain(secret);
    expect(protectedApiKey).toEqual(expect.any(String));
    expect((await readdir(data)).filter(file => file.startsWith('model-providers'))).toEqual(['model-providers.json']);
    const response = await app.inject('/api/model-providers');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual([{ ...sample, hasKey: true, enabled: true }]);
    expect(response.body).not.toContain(protectedApiKey);
    expect(response.body).not.toContain(secret);
    const reloaded = new ModelProviders(data, protector);
    await reloaded.load();
    expect((await reloaded.resolveProvider(sample.id))?.apiKey).toBe(secret);
    expect(await readFile(config, 'utf8')).toBe(original);
    expect(await app.inject({method:'POST',url:'/api/model-providers/discover',payload:{...sample}})).toMatchObject({statusCode:200});
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer ' + secret);
    expect(await reloaded.withStoredKey(sample.id, { ...sample, baseUrl: 'https://other.test/v1' })).not.toHaveProperty('apiKey', secret);
    await reloaded.save(sample.id, { ...sample, baseUrl: 'https://other.test/v1' });
    expect(reloaded.list()[0]?.hasKey).toBe(false);
    expect(await readFile(config, 'utf8')).not.toContain(protectedApiKey);
  } finally {
    fetcher.mockRestore();
    await context.app.close();
    await rm(data, { recursive: true, force: true });
  }
});

it('keeps legacy file byte-for-byte if migration cannot finish, fails closed and still allows removing keys', async () => {
  const data = await mkdtemp(join(tmpdir(), 'provider-protection-'));
  const config = join(data, 'model-providers.json');
  const blocked = {
    seal: vi.fn(fixtureProtector().seal).mockRejectedValueOnce(new Error('backend said ' + secret)),
    open: vi.fn(async () => { throw new Error(secret); }),
  };
  const original = JSON.stringify([{ ...sample, apiKey: secret }]);
  await writeFile(config, original);
  const context = await buildApp({ logPath: join(data, 'events.jsonl'), providerKeyProtector: blocked, catalog: [], logger: false });
  try {
    expect(await readFile(config, 'utf8')).toBe(original);
    expect((await context.app.inject('/api/model-providers')).json()[0]).toMatchObject({hasKey: true,keyUnavailable:true});
    const response = await context.app.inject({method:'POST',url:'/api/model-providers/check',payload:{...sample}});
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain(secret);
    blocked.seal.mockRejectedValueOnce(new Error(secret));
    const save = await context.app.inject({method:'POST',url:'/api/model-providers',payload:{...sample, apiKey: 'a-different-fixture-key'}});
    expect(save.statusCode).toBe(503);
    expect(await readFile(config, 'utf8')).toBe(original);
    expect((await context.app.inject({method:'DELETE',url:'/api/model-providers/' + sample.id})).statusCode).toBe(200);
    expect(JSON.parse(await readFile(config, 'utf8'))).toEqual([]);
  } finally {
    await context.app.close();
    await rm(data, { recursive: true, force: true });
  }
});

it('refuses a moved or unavailable credential without network I/O, and desktop can replace it', async () => {
  const data = await mkdtemp(join(tmpdir(), 'provider-protection-'));
  const config = join(data, 'model-providers.json');
  const workbench = fixtureProtector();
  const providers = new ModelProviders(data, workbench);
  const fetcher = vi.spyOn(globalThis, 'fetch');
  try {
    await providers.save(undefined, { ...sample, apiKey: secret });
    const [saved] = JSON.parse(await readFile(config, 'utf8'));
    await writeFile(config, JSON.stringify([{...saved, baseUrl:'https://other.test/v1' }]));
    await providers.load();
    const runner = new HttpModelRunner(providers);
    const result = await runner.run({
      runId:'test',nodeId:'test',agentId:saved.id,bin:'http-model',argv:[],cwd:data,policy:'default',timeoutMs:1000,
    }, () => {});
    expect(result).toMatchObject({ ok:false, error:expect.stringContaining('无法解锁') });
    expect(fetcher).not.toHaveBeenCalled();
    const cli = new ModelProviders(data);
    await cli.load();
    expect(cli.list()[0]).toMatchObject({ hasKey:true,keyUnavailable:true });
    await expect(cli.save(saved.id, {...sample,apiKey:secret})).rejects.toMatchObject({status:503});
    await expect(new ModelProviders(data,fixtureProtector()).load()).resolves.toBeUndefined();
    const changedAccount = new ModelProviders(data,fixtureProtector());
    await changedAccount.load();
    await expect(changedAccount.resolveProvider(saved.id)).rejects.toMatchObject({status:503});
    await providers.save(saved.id, { ...sample, apiKey: 'new-fixture-key' });
    expect((await providers.resolveProvider(saved.id))?.apiKey).toBe('new-fixture-key');
    expect(await readFile(config, 'utf8')).not.toContain('new-fixture-key');
  } finally {
    fetcher.mockRestore();
    await rm(data, { recursive: true, force: true });
  }
});
