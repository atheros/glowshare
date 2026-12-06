import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';

const origin = process.env.GS_ADMIN_ORIGIN;
assert.ok(origin, 'Set GS_ADMIN_ORIGIN to the running container origin');

const setup = readFileSync(0, 'utf8');
const adminPassword = /^Admin[ \t]+admin[ \t]+(\S+)$/m.exec(setup)?.[1];
const viewerPassword = /^Viewer[ \t]+viewer[ \t]+(\S+)$/m.exec(setup)?.[1];
assert.ok(adminPassword && viewerPassword, 'GlowShare setup did not supply both account passwords');

function request(path: string, init?: RequestInit) {
  return fetch(new URL(path, origin), { ...init, redirect: 'manual', signal: AbortSignal.timeout(5000) });
}

const deadline = Date.now() + 30_000;
while (true) {
  const health = await request('/health').catch(() => undefined);
  if (health?.ok && await health.text() === 'OK') break;
  if (Date.now() >= deadline) throw new Error('GlowShare did not become healthy within 30 seconds');
  await setTimeout(250);
}

const login = await request('/api/login', {
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: adminPassword }),
});
assert.equal(login.status, 200, 'Admin login failed');
const cookie = login.headers.get('set-cookie')?.split(';', 1)[0];
assert.ok(cookie, 'Admin login did not issue a session cookie');

const slug = 'docker-smoke';
const content = 'GlowShare Docker smoke test\n';
const form = new FormData();
form.set('slug', slug);
form.set('settings', JSON.stringify({ viewers: null, publishers: [], expiresAt: null }));
form.set('files', new Blob([content], { type: 'text/plain' }), 'smoke.txt');
const published = await request('/api/sites', { method: 'POST', headers: { Origin: origin, Cookie: cookie }, body: form });
assert.equal(published.status, 201, 'Publishing a file failed');
const sharePath = `/s/${slug}/`;
assert.equal((await published.json()).url, new URL(sharePath, origin).href, 'Publishing returned an unexpected share URL');

const anonymous = await request(sharePath);
assert.equal(anonymous.status, 401, 'The published file should require viewer credentials');
const credentials = Buffer.from(`viewer:${viewerPassword}`).toString('base64');
const viewed = await request(sharePath, { headers: { Authorization: `Basic ${credentials}` } });
assert.equal(viewed.status, 200, 'Fetching the published file as a viewer failed');
assert.equal(await viewed.text(), content, 'The published file did not match the upload');
console.log('GlowShare Docker smoke test passed');
