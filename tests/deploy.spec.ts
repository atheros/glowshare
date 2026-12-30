import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type APIRequestContext } from '@playwright/test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { pack } from '../cli/src/archive.ts';
import { check, request as publisherRequest, result, submit } from '../cli/src/client.ts';
import { destination, parseConfig } from '../cli/src/config.ts';
import { adminUrl, test } from './fixture.ts';

const target = { host: adminUrl, site: 'cli-test', name: 'demo' };
const archive = zipSync({ 'index.html': strToU8('new release') });
const headers = { Origin: adminUrl };

async function createSite(request: APIRequestContext, admin: { username: string; password: string }, publisher: string) {
  const { username, password } = admin;
  expect((await request.post(`${adminUrl}/api/login`, { headers, data: { username, password } })).ok()).toBe(true);
  const created = await request.post(`${adminUrl}/api/sites`, { headers, multipart: {
    slug: target.site, settings: JSON.stringify({ publishers: [publisher], viewers: 'public', expiresAt: null }),
    files: { name: 'old.txt', mimeType: 'text/plain', buffer: Buffer.from('old') },
  } });
  expect(created.status()).toBe(201);
}

test('resolves nearest config, targets and relative sources before connecting', async ({ server }, info) => {
  const root = info.outputPath('project');
  const folder = join(root, 'dist');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'index.html'), 'hello');
  const other = { host: 'https://other.example.test', site: 'alternate', source: 'other.zip' };
  const targets = { demo: { host: adminUrl, site: target.site }, other };
  const config = { targets, defaultTarget: 'demo', source: 'dist', $schema: 'https://ignored.invalid' };
  await writeFile(join(root, '.glowshare.json'), JSON.stringify(config));
  expect(await destination(folder)).toMatchObject({ ...target, path: folder });
  expect(await destination(folder, 'other')).toMatchObject({ host: other.host, path: join(root, 'other.zip') });
  expect((await destination(folder, 'other', 'release.zip')).path).toBe(join(folder, 'release.zip'));
  expect(Object.keys(unzipSync(await pack(folder)))).toEqual(['index.html']);
  const path = join(root, 'other.zip');
  await writeFile(path, archive);
  expect(Buffer.from(await pack(path))).toEqual(Buffer.from(archive));
  expect(() => parseConfig({ ...config, password: server.publisher.password })).toThrow(/password/);
  expect(() => parseConfig({ targets: { demo: { ...other, host: 'http://remote.test' } } })).toThrow(/host/);
  expect(() => parseConfig({ ...config, defaultTarget: 'missing' })).toThrow(/defaultTarget/);
  await writeFile(join(root, '.glowshare.json'), JSON.stringify({ targets }));
  await expect(destination(folder)).rejects.toThrow(/demo, other/);
});

test('verifies exact public and restricted revisions on another origin, survives restart and respects grants', async ({ request, server }) => {
  const siteOrigin = `http://127.0.0.1:${new URL(adminUrl).port}`;
  const options = { publishing: true, mcpDisabled: true, siteOrigin };
  const auth = server.publisher.header;
  const url = `${siteOrigin}/s/${target.site}/`;
  const path = `sites/${target.site}/deployments`;
  await server.restart(undefined, options);
  try {
    await createSite(request, server.admin, server.publisher.username);
    expect((await result(await publisherRequest(adminUrl, 'publisher', auth))).name).toBe(server.publisher.username);
    expect((await result(await publisherRequest(adminUrl, 'sites', server.otherPublisher.header))).sites).toEqual([]);
    const first = await submit(target, auth, archive);
    expect(await check(target, auth, first, true, 6)).toMatchObject({ url });
    expect((await fetch(url + 'old.txt')).status).toBe(404);
    expect(await (await fetch(url)).text()).toBe('new release');
    const failed = await submit(target, auth, strToU8('bad zip'));
    await expect(check(target, auth, failed, true, 6)).rejects.toThrow(/failed/);
    expect((await check(target, auth, first, false, 6)).url).toBeUndefined();
    const settings = { publishers: [server.publisher.username], viewers: [], expiresAt: null };
    expect((await request.patch(`${adminUrl}/api/sites/${target.site}`, { headers, data: settings })).ok()).toBe(true);
    const id = await submit(target, auth, archive);
    expect(await check(target, auth, id, true, 6)).toMatchObject({ url });
    await expect(check(target, auth, first, true, 6)).rejects.toThrow(/superseded/);
    const status = () => publisherRequest(adminUrl, `${path}/${id}`, auth);
    const proof = (await result(await status())).proof;
    expect(proof).toBeTruthy();
    expect((await fetch(url, { headers: { 'X-GlowShare-Proof': proof } })).status).toBe(401);
    expect((await fetch(url, { method: 'HEAD' })).status).toBe(401);
    await server.restart(async () => {
      const dir = join(server.dataDir, 'deployments');
      expect((await readdir(dir)).filter(file => file.endsWith('.zip'))).toEqual([]);
      const path = join(dir, `${id}.json`);
      const job = JSON.parse(await readFile(path, 'utf8'));
      await writeFile(path, JSON.stringify({ ...job, state: 'publishing', revision: undefined, finished: undefined }));
    }, options);
    expect(await check(target, auth, id, true, 6)).toMatchObject({ url });
    const { username, password } = server.admin;
    await request.post(`${adminUrl}/api/login`, { headers, data: { username, password } });
    await request.patch(`${adminUrl}/api/sites/${target.site}`, { headers, data: { ...settings, publishers: [] } });
    expect((await status()).status).toBe(403);
  } finally { await server.restart(); }
});

test('withholds the URL on stale 200s and gives the exact resume command', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (_, options) => {
    if (options?.method === 'HEAD') {
      expect(new Headers(options.headers).has('authorization')).toBe(false);
      expect(options.redirect).toBe('manual');
      return new Response(null, { headers: { 'X-GlowShare-Revision': 'old' } });
    }
    return Response.json({ state: 'published', id: 'dep_test', revision: 'new', url: `${adminUrl}/s/cli-test/` });
  };
  try {
    await expect(check(target, 'secret', 'dep_test', true, 1)).rejects.toThrow(/^Timed out. Resume with glowshare status dep_test --target demo --wait$/);
  } finally { globalThis.fetch = original; }
});
