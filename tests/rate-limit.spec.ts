import { expect } from '@playwright/test';
import { createApp } from '../src/server/app.ts';
import { readConfig } from '../src/server/config.ts';
import { createRateLimit, rateLimitClient, RateLimited, rateLimits } from '../src/server/rate-limit.ts';
import { Storage } from '../src/server/storage.ts';
import { adminUrl, siteUrl, test } from './fixture.ts';

test('refills rate limits over time and keeps client budgets independent', () => {
  const take = createRateLimit({ burst: 2, perMinute: 60 });
  take('a', 0);
  take('a', 0);
  expect(() => take('a', 500)).toThrow(RateLimited);
  expect(() => take('b', 500)).not.toThrow();
  expect(() => take('a', 1_000)).not.toThrow();
  expect(() => take('a', 1_000)).toThrow(RateLimited);
});

test('recognizes IPv4 and IPv6 loopback addresses without exempting a forwarded address', () => {
  const options = { exemptLoopback: true };
  for (const address of ['127.0.0.1', '::ffff:127.0.0.1', '0:0:0:0:0:0:0:1']) {
    expect(rateLimitClient(address, options)).toBeNull();
  }
  expect(rateLimitClient('192.0.2.1', { ...options, forwardedFor: '127.0.0.1' })).toBe('127.0.0.1');
  expect(rateLimitClient('::2', options)).toBe('0:0:0:0::/64');
});

test('a loopback proxy still limits visitors by the last forwarded address and IPv6 subnet', async () => {
  const config = readConfig({ GS_TRUST_PROXY: 'true' });
  const storage = new Storage(config.dataDir, config.siteOrigin.origin);
  const app = createApp(config, { admins: {}, viewers: {}, publishers: {}, defaultViewers: [] }, storage);
  const login = (forwardedFor: string) => app.request(
    new URL('/api/login', config.adminOrigin),
    { method: 'POST', headers: { Host: config.adminOrigin.host, Origin: config.adminOrigin.origin, 'X-Forwarded-For': forwardedFor }, body: '{}' },
    { remoteAddress: '127.0.0.1' },
  );

  for (let index = 0; index < rateLimits.login.burst; index++) {
    expect((await login('198.51.100.1, 2001:db8:0:1::1')).status).toBe(401);
  }
  expect((await login('198.51.100.2, 2001:db8:0000:0001::2')).status).toBe(429);
  expect((await login('198.51.100.2, 2001:db8:0:2::2')).status).toBe(401);
});

test('keeps dashboard, published-site, and health check traffic separate', async () => {
  const config = readConfig({});
  const storage = new Storage(config.dataDir, config.siteOrigin.origin);
  const app = createApp(config, { admins: {}, viewers: {}, publishers: {}, defaultViewers: [] }, storage);
  const get = (origin: URL, path: string) => app.request(
    new URL(path, origin), { headers: { Host: origin.host } }, { remoteAddress: '192.0.2.1' },
  );
  for (let index = 0; index < rateLimits.dashboard.burst; index++) {
    expect((await get(config.adminOrigin, '/api/dashboard')).status).toBe(401);
  }
  expect((await get(config.adminOrigin, '/api/dashboard')).status).toBe(429);
  expect((await get(config.adminOrigin, '/health')).status).toBe(200);
  expect((await get(config.siteOrigin, '/s/unknown/')).status).toBe(404);
});

test('direct localhost requests can exceed the sign-in rate limit and still require credentials', async ({ request, server }) => {
  for (let index = 0; index <= rateLimits.login.burst; index++) {
    const response = await request.post(`${adminUrl}/api/login`, {
      headers: { Origin: adminUrl },
      data: { username: server.admin.username, password: 'wrong password' },
    });
    expect(response.status()).toBe(401);
  }
  const accepted = await request.post(`${adminUrl}/api/login`, {
    headers: { Origin: adminUrl },
    data: { username: server.admin.username, password: server.admin.password },
  });
  expect(accepted.status()).toBe(200);
});

test('a public origin limits direct clients and loopback peers when proxy trust is off', async () => {
  const config = readConfig({ GS_ADMIN_ORIGIN: 'https://publish.example.test' });
  const storage = new Storage(config.dataDir, config.siteOrigin.origin);
  const app = createApp(config, { admins: {}, viewers: {}, publishers: {}, defaultViewers: [] }, storage);
  for (const remoteAddress of ['192.0.2.1', '127.0.0.1']) {
    for (let index = 0; index <= rateLimits.login.burst; index++) {
      const response = await app.request(new URL('/api/login', config.adminOrigin), {
        method: 'POST', headers: { Host: config.adminOrigin.host, Origin: config.adminOrigin.origin, 'X-Forwarded-For': `192.0.2.${index + 2}` },
        body: '{}',
      }, { remoteAddress });
      expect(response.status).toBe(index < rateLimits.login.burst ? 401 : 429);
      if (response.status === 429) expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    }
  }
});

test('throttles proxied Basic Auth guesses while allowing requests with cached viewer credentials', async ({ request, server }) => {
  await server.restart(undefined, { trustProxy: true });
  const login = await request.post(`${adminUrl}/api/login`, {
    headers: { Origin: adminUrl }, data: { username: server.admin.username, password: server.admin.password },
  });
  expect(login.status()).toBe(200);
  const publish = await request.post(`${adminUrl}/api/sites`, {
    headers: { Origin: adminUrl },
    multipart: {
      slug: 'rate-limit-check',
      settings: JSON.stringify({ viewers: null, publishers: [], expiresAt: null }),
      files: { name: 'index.html', mimeType: 'text/html', buffer: Buffer.from('<!doctype html><title>Private site</title>') },
    },
  });
  expect(publish.status()).toBe(201);
  const viewerUrl = `${siteUrl}/s/rate-limit-check/`;
  const viewerHeaders = { Authorization: server.defaultViewer.header, 'X-Forwarded-For': '192.0.2.1' };
  const wrongPassword = (name: string) => ({ ...viewerHeaders, Authorization: `Basic ${Buffer.from(`${name}:wrong password`).toString('base64')}` });
  expect((await request.get(viewerUrl, { headers: viewerHeaders })).status()).toBe(200);
  for (let index = 1; index < rateLimits.basicAuth.burst; index++) {
    expect((await request.get(viewerUrl, { headers: wrongPassword(server.defaultViewer.username) })).status()).toBe(401);
  }
  const rejected = await request.get(viewerUrl, { headers: wrongPassword(server.defaultViewer.username) });
  expect(rejected.status()).toBe(429);
  expect(Number(rejected.headers()['retry-after'])).toBeGreaterThan(0);
  expect((await request.get(viewerUrl, { headers: viewerHeaders })).status()).toBe(200);
  expect((await request.get(`${adminUrl}/mcp`, { headers: wrongPassword(server.publisher.username) })).status()).toBe(401);
});
