import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { hash } from 'bcryptjs';
import { createApp } from '../src/server/app.ts';
import { loadAuth } from '../src/server/auth.ts';
import { readConfig } from '../src/server/config.ts';
import { Storage } from '../src/server/storage.ts';

// oxlint-disable-next-line eslint/no-empty-pattern -- Playwright passes testInfo after the fixtures object.
test('bootstraps an admin who can sign in and keeps the saved account on restart', async ({}, testInfo) => {
  const username = 'deploy-admin';
  const password = 'test bootstrap password';
  const passwordHash = await hash(password, 4);
  const config = readConfig({
    GS_AUTH_FILE: testInfo.outputPath('accounts', 'auth.json'),
    GS_DATA_DIR: testInfo.outputPath('sites'),
    GS_BOOTSTRAP_ADMIN_USERNAME: username,
    GS_BOOTSTRAP_ADMIN_PASSWORD_HASH: passwordHash,
  });
  const auth = await loadAuth(config.authFile, config.bootstrapAdmin);
  const saved = await readFile(config.authFile, 'utf8');
  expect(JSON.parse(saved)).toEqual({ admins: { [username]: passwordHash }, viewers: {}, defaultViewers: [], publishers: {} });

  const storage = new Storage(config.dataDir, config.siteOrigin.origin);
  await storage.initialize();
  const app = createApp(config, auth, storage);
  const login = (attempt: string) => app.request(`${config.adminOrigin.origin}/api/login`, {
    method: 'POST',
    headers: { Host: config.adminOrigin.host, Origin: config.adminOrigin.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: attempt }),
  }, { remoteAddress: '127.0.0.1' });
  expect((await login(passwordHash)).status).toBe(401);
  expect((await login(password)).status).toBe(200);

  const changed = { username: 'another-admin', passwordHash: await hash('another password', 4) };
  expect(await loadAuth(config.authFile, changed)).toEqual(auth);
  expect(await loadAuth(config.authFile)).toEqual(auth);
  expect(await readFile(config.authFile, 'utf8')).toBe(saved);
});

// oxlint-disable-next-line eslint/no-empty-pattern -- Playwright passes testInfo after the fixtures object.
test('requires a username and bcrypt hash to initialize a missing auth file', async ({}, testInfo) => {
  const authFile = testInfo.outputPath('auth.json');
  await expect(loadAuth(authFile)).rejects.toThrow('Auth configuration missing');
  await expect(loadAuth(authFile, { username: 'admin' })).rejects.toThrow('GS_BOOTSTRAP_ADMIN_PASSWORD_HASH');
  await expect(loadAuth(authFile, { username: 'admin', passwordHash: 'plaintext' })).rejects.toThrow('bcrypt hash');
  await expect(loadAuth(authFile, { username: 'invalid name', passwordHash: await hash('test password', 4) }))
    .rejects.toThrow('GS_BOOTSTRAP_ADMIN_USERNAME');
  await expect(readFile(authFile, 'utf8')).rejects.toHaveProperty('code', 'ENOENT');
});

// oxlint-disable-next-line eslint/no-empty-pattern -- Playwright passes testInfo after the fixtures object.
test('concurrent first starts use the same saved account', async ({}, testInfo) => {
  const authFile = testInfo.outputPath('auth.json');
  const passwordHash = await hash('test password', 4);
  const [first, second] = await Promise.all([
    loadAuth(authFile, { username: 'first', passwordHash }),
    loadAuth(authFile, { username: 'second', passwordHash }),
  ]);
  expect(first).toEqual(second);
  expect(Object.keys(first.admins)).toHaveLength(1);
  expect(await loadAuth(authFile)).toEqual(first);
});
