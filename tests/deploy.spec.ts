import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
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

async function createSite(request: APIRequestContext, admin: { username: string; password: string }, publisher: string, slug = target.site) {
  const { username, password } = admin;
  expect((await request.post(`${adminUrl}/api/login`, { headers, data: { username, password } })).ok()).toBe(true);
  const created = await request.post(`${adminUrl}/api/sites`, { headers, multipart: {
    slug, settings: JSON.stringify({ publishers: [publisher], viewers: 'public', expiresAt: null }),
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

const cli = promisify(execFile);
const bin = resolve('cli/dist/index.js');

test('init writes a valid config once, previews offline and reports only verified URLs in JSON', async ({ request, server }, info) => {
  await server.restart(undefined, { publishing: true });
  const cwd = info.outputPath('setup');
  const site = 'init-demo';
  const publisher = server.publisher.username;
  try {
    await createSite(request, server.admin, publisher, site);
    const { secret } = await (await request.post(`${adminUrl}/api/sites/${site}/tokens`, {
      headers, data: { publisher, name: 'Recipe', expiresAt: null },
    })).json();
    await mkdir(join(cwd, 'dist'), { recursive: true });
    await writeFile(join(cwd, 'dist', 'index.html'), 'hello');
    await writeFile(join(cwd, 'bundle.zip'), archive);
    const env = { ...process.env, GLOWSHARE_TOKEN: secret, GLOWSHARE_ORIGIN: adminUrl };
    const run = async (...args: string[]) => {
      const { stdout, stderr } = await cli(process.execPath, [bin, ...args, '--json'], { env, cwd });
      expect(stdout + stderr).not.toContain(secret);
      expect(stderr).not.toContain('/s/');
      return JSON.parse(stdout);
    };
    const config = await run('init', adminUrl, '--site', site);
    expect(config).toEqual(parseConfig(JSON.parse(await readFile(join(cwd, '.glowshare.json'), 'utf8'))));
    await expect(run('init', adminUrl, '--site', site)).rejects.toMatchObject({ stdout: expect.stringContaining('EEXIST') });
    env.GLOWSHARE_ORIGIN = 'https://wrong.example.org';
    expect(await run('deploy', '--dry-run')).toMatchObject({
      site, host: adminUrl, target: 'demo', files: [{ path: 'index.html', bytes: 5 }],
    });
    expect((await run('deploy', 'bundle.zip', '--dry-run')).files).toEqual([{ path: 'index.html', bytes: 11 }]);
    expect(await (await request.get(`${adminUrl}/s/${site}/`)).text()).toBe('old');
    env.GLOWSHARE_ORIGIN = adminUrl;
    const accepted = await run('deploy', '--no-wait');
    expect(accepted).toEqual({ id: expect.stringMatching(/^dep_/) });
    expect(await run('status', accepted.id)).not.toHaveProperty('url');
    const verified = { state: 'published', url: `${adminUrl}/s/${site}/` };
    expect(await run('status', accepted.id, '--wait')).toEqual({ id: accepted.id, ...verified });
    expect(await run('deploy')).toMatchObject(verified);
  } finally { await server.restart(); }
});

test('CI login binds tokens to the exact origin, site, grant, expiry and revocation', async ({ request, server }, info) => {
  await server.restart(undefined, { publishing: true, mcpDisabled: true });
  const site = 'ci-demo';
  const publisher = server.publisher.username;
  const path = `${adminUrl}/api/sites/${site}/tokens`;
  try {
    await createSite(request, server.admin, publisher, site);
    await createSite(request, server.admin, publisher, 'other-ci');
    const create = (expiresAt: string | null) => request.post(path, { headers, data: { publisher, name: 'CI', expiresAt } });
    expect((await create(new Date(0).toISOString())).status()).toBe(400);
    const { secret, id } = await (await create(null)).json();
    const env = { ...process.env, GLOWSHARE_TOKEN: secret, GLOWSHARE_ORIGIN: adminUrl };
    const login = (host: string) => cli(process.execPath, [bin, 'login', host], { env });
    expect((await login(adminUrl)).stdout).toBe('');
    await expect(login('https://another.example.test')).rejects.toMatchObject({ stderr: expect.stringContaining('Target does not match GLOWSHARE_ORIGIN.') });
    const auth = `Bearer ${secret}`;
    expect((await result(await publisherRequest(adminUrl, 'sites', auth))).sites).toEqual([{ id: site, expiresAt: null }]);
    await expect(submit({ ...target, site: 'other-ci' }, auth, archive)).rejects.toThrow(/403/);
    const list = await (await request.get(path)).json();
    expect(list[0].lastUsed).toBeTruthy();
    expect(JSON.stringify(list)).not.toContain(secret);
    expect(await readFile(join(server.dataDir, 'deployment-tokens.json'), 'utf8')).not.toContain(secret);

    const cwd = info.outputPath('ci');
    await mkdir(cwd, { recursive: true });
    await writeFile(join(cwd, '.glowshare.json'), JSON.stringify({ targets: { demo: { host: adminUrl, site, source: 'app.zip' } } }));
    await writeFile(join(cwd, 'app.zip'), archive);
    const run = await cli(process.execPath, [bin, 'deploy', '--no-wait'], { env, cwd });
    expect(run.stdout.trim()).toMatch(/^dep_[\w-]+$/);
    expect(run.stderr).not.toContain(secret);
    expect(run.stderr).not.toContain('/s/');
    expect((await cli(process.execPath, [bin, 'status', run.stdout.trim(), '--wait'], { env, cwd })).stdout.trim()).toBe(`${adminUrl}/s/${site}/`);
    expect((await request.delete(`${path}/${id}`, { headers })).status()).toBe(204);
    expect((await publisherRequest(adminUrl, 'publisher', auth)).status).toBe(401);
    const queuedId = 'dep_00000000-0000-4000-8000-000000000000';
    const dir = join(server.dataDir, 'deployments');
    const record = join(dir, `${queuedId}.json`);
    await server.restart(async () => {
      const job = JSON.parse(await readFile(join(dir, `${run.stdout.trim()}.json`), 'utf8'));
      await writeFile(record, JSON.stringify({ ...job, id: queuedId, state: 'queued', finished: undefined, revision: undefined }));
      await writeFile(join(dir, `${queuedId}.zip`), archive);
    }, { publishing: true, mcpDisabled: true });
    await expect.poll(async () => JSON.parse(await readFile(record, 'utf8')).state).toBe('failed');
    const { username, password } = server.admin;
    await request.post(`${adminUrl}/api/login`, { headers, data: { username, password } });
    const expiring = await (await create(new Date(Date.now() + 500).toISOString())).json();
    await expect.poll(async () => (await publisherRequest(adminUrl, 'publisher', `Bearer ${expiring.secret}`)).status).toBe(401);
  } finally { await server.restart(); }
});
