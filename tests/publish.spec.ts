import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { strToU8, zipSync } from 'fflate';
import { createAuthenticator, AuthenticationBusyError } from '../src/server/auth.ts';
import { compare, hash } from 'bcryptjs';
import { lookup } from 'mime-types';
import { build } from 'vite';
import packageJson from '../package.json' with { type: 'json' };
import { expiryWarningMs } from '../src/shared/contracts.ts';
import { adminUrl, siteUrl, test } from './fixture.ts';
import { roomOrigin, startConnectionService, trackerOrigin, unlistedRoomOrigin, unlistedTrackerOrigin } from './connection-service.ts';

const html = (title: string, extra = '') => `<!doctype html><title>${title}</title>${extra}<h1>${title}</h1>`;
const file = (name: string, content: string) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });
const zip = (name: string, entries: Record<string, string>) => ({
  name, mimeType: 'application/zip', buffer: Buffer.from(zipSync(Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, strToU8(value)])))),
});
const dashboard = (page: Page) => page.getByRole('heading', { name: 'Publish & share.' });
const publishPanel = (page: Page) => page.getByRole('region', { name: 'New publication' });
const picker = (page: Page) => publishPanel(page).locator('input[type="file"]');
const siteRow = (page: Page, id: string) => page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: id, exact: true }) });
const viewerHeaders = ({ header }: { header: string }) => ({ Authorization: header });
const separateSiteOrigin = `http://127.0.0.1:${new URL(adminUrl).port}`;

async function signIn(page: Page, account: { username: string; password: string }, path = '/dashboard/publish') {
  await page.goto(adminUrl + path);
  await page.getByLabel('Username').fill(account.username);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(path === '/' ? page.getByRole('heading', { name: 'Dashboard' }) : dashboard(page)).toBeVisible();
}

async function publish(page: Page, slug: string, payload = file('index.html', html(slug))) {
  await picker(page).setInputFiles(payload);
  await page.getByLabel('Link slug').fill(slug);
  await page.getByRole('button', { name: 'Publish site' }).click();
  await expect(siteRow(page, slug)).toBeVisible();
}

async function manage(page: Page, id: string) {
  await siteRow(page, id).getByRole('button', { name: 'Manage' }).click();
  const dialog = page.getByRole('dialog', { name: 'Manage site' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function manageSecurity(page: Page, id: string) {
  const dialog = await manage(page, id);
  await dialog.getByRole('tab', { name: 'Security', exact: true }).click();
  return dialog;
}

function localTime(offsetMs: number) {
  const date = new Date(Date.now() + offsetMs);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

test('uses square pink controls and supports keyboard navigation through site management', async ({ page, server }) => {
  const styleViolations: string[] = [];
  page.on('console', message => {
    if (message.text().includes('Content Security Policy')) styleViolations.push(message.text());
  });
  await signIn(page, server.admin);
  await expect(page.getByText(`v${packageJson.version}`, { exact: true })).toBeVisible();
  const publication = publishPanel(page);
  const publishButton = publication.getByRole('button', { name: 'Publish site' });
  await expect(publication).toHaveCSS('border-top-left-radius', '0px');
  await expect(publishButton).toHaveCSS('border-top-left-radius', '0px');
  await expect(publishButton).toHaveCSS('background-color', 'rgb(197, 34, 92)');
  await expect(publishButton).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(page.locator('.brand-mark')).toHaveCSS('background-color', 'rgb(167, 25, 76)');
  await expect(page.locator('.brand-mark')).toHaveCSS('color', 'rgb(255, 255, 255)');

  const viewerAccess = publication.getByRole('combobox', { name: 'Viewer access' });
  await viewerAccess.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(viewerAccess).toHaveText('Anyone with the link');
  await expect(viewerAccess).toBeFocused();
  await viewerAccess.press('Enter');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(viewerAccess).toHaveText('Choose viewers');
  await expect(viewerAccess).toBeFocused();
  const viewer = publication.getByRole('checkbox', { name: server.defaultViewer.username });
  await viewer.press('Space');
  await expect(viewer).not.toBeChecked();
  await viewer.press('Space');
  await expect(viewer).toBeChecked();

  await picker(page).setInputFiles(file('first.txt', 'temporary selection'));
  await picker(page).setInputFiles(file('second.txt', 'replacement selection'));
  await expect(publication.getByRole('list', { name: 'Selected files' })).toContainText('second.txt');
  await expect(publication.getByText('first.txt')).toHaveCount(0);
  await publish(page, 'keyboard-demo');

  const trigger = siteRow(page, 'keyboard-demo').getByRole('button', { name: 'Manage' });
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Manage site' });
  await expect(dialog).toHaveCSS('border-top-left-radius', '0px');
  const settings = dialog.getByRole('tab', { name: 'Settings' });
  const security = dialog.getByRole('tab', { name: 'Security' });
  await settings.press('ArrowRight');
  await expect(security).toBeFocused();
  await expect(security).toHaveAttribute('aria-selected', 'true');
  await dialog.getByRole('textbox', { name: 'Allowed connections' }).fill('https://example.org');
  await security.press('ArrowLeft');
  await settings.press('ArrowRight');
  await expect(dialog.getByRole('textbox', { name: 'Allowed connections' })).toHaveValue('https://example.org');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(styleViolations).toEqual([]);
  const cleanup = await page.request.delete(`${adminUrl}/api/sites/keyboard-demo`, { headers: { Origin: adminUrl } });
  expect(cleanup.ok()).toBe(true);
});

test('exposes named dashboard controls and their actions to the ui-sdk agent bridge', async ({ page, server }) => {
  const output = await build({
    logLevel: 'silent',
    build: { write: false },
    plugins: [{
      name: 'glowshare-agent-test',
      transform(code, id) {
        if (id.endsWith('/src/client/main.tsx')) {
          return `${code}\nimport { createAgent } from '@ui-sdk/react/agent';\nglobalThis.glowShareTestAgent = createAgent();`;
        }
      },
    }],
  });
  const builds = Array.isArray(output) ? output : [output];
  const assets = new Map(builds.flatMap(result => 'output' in result ? result.output : []).map(asset => [asset.fileName, asset]));
  await page.route(`${adminUrl}/**`, async route => {
    const { pathname } = new URL(route.request().url());
    const asset = assets.get(pathname.startsWith('/dashboard') ? 'index.html' : pathname.slice(1));
    if (!asset) return route.fallback();
    const content = asset.type === 'chunk' ? asset.code : asset.source;
    const response = asset.fileName === 'index.html' ? await route.fetch() : undefined;
    await route.fulfill({ response, contentType: lookup(asset.fileName) || 'application/octet-stream',
      body: typeof content === 'string' ? content : Buffer.from(content) });
  });
  await signIn(page, server.admin);

  const { labels, unnamed, accessOptions, result } = await page.evaluate(async () => {
    const { glowShareTestAgent: agent } = globalThis as typeof globalThis & {
      glowShareTestAgent: ReturnType<typeof import('@ui-sdk/react/agent').createAgent>;
    };
    const controls = agent.snapshot().filter(entry => !entry.offPage && entry.component !== 'more');
    const slug = controls.find(entry => entry.label?.startsWith('Link slug'));
    const access = controls.find(entry => entry.label === 'Viewer access');
    const customAccess = access?.items?.find(item => item.label === 'Choose viewers');
    const result = slug && access && customAccess ? await agent.act({ steps: [
      { ref: slug.ref, action: 'setValue', args: ['agent-preview'] },
      { ref: access.ref, action: 'setValue', args: [customAccess.label] },
    ] }) : null;
    return {
      labels: controls.map(entry => entry.label),
      accessOptions: access?.items?.map(item => item.label),
      unnamed: controls.filter(entry => !entry.label).map(entry => entry.component),
      result,
    };
  });
  expect(unnamed).toEqual([]);
  expect(accessOptions).toContain('Anyone with the link');
  expect(labels).toEqual(expect.arrayContaining(['Viewer access', 'Set expiry', 'Site security', 'MCP publisher access', 'Publish site']));
  expect(result?.ok, result?.error?.message).toBe(true);
  await expect(page.getByLabel('Link slug')).toHaveValue('agent-preview');
  await expect(page.getByRole('combobox', { name: 'Viewer access' })).toHaveText('Choose viewers');
  await publish(page, 'agent-preview');
  const dialog = await manage(page, 'agent-preview');
  await dialog.getByRole('tab', { name: 'Accounts' }).click();
  await dialog.getByLabel('Viewer password').fill('secret-test-value');
  const accountControls = await page.evaluate(() => {
    const { glowShareTestAgent } = globalThis as typeof globalThis & {
      glowShareTestAgent: ReturnType<typeof import('@ui-sdk/react/agent').createAgent>;
    };
    return glowShareTestAgent.snapshot();
  });
  expect(accountControls.map(control => control.label)).toEqual(expect.arrayContaining(['Viewer username', 'Viewer password', 'Create account']));
  expect(JSON.stringify(accountControls)).not.toContain('secret-test-value');
  await page.goto(adminUrl + '/dashboard/sites');
  await expect(page.getByLabel('Search sites')).toBeVisible();
  const search = await page.evaluate(async () => {
    const { glowShareTestAgent: agent } = globalThis as typeof globalThis & {
      glowShareTestAgent: ReturnType<typeof import('@ui-sdk/react/agent').createAgent>;
    };
    return agent.act({ steps: [
      { ref: 'Search sites', action: 'setValue', args: ['agent-preview'] },
      { ref: 'Filter sites', action: 'setValue', args: ['Restricted'] },
    ] });
  });
  expect(search.ok, search.error?.message).toBe(true);
  await expect(page.getByLabel('Search sites')).toHaveValue('agent-preview');
  await expect(page.getByRole('combobox', { name: 'Filter sites' })).toHaveText('Restricted');
  await expect(siteRow(page, 'agent-preview')).toBeVisible();
  const cleanup = await page.request.delete(`${adminUrl}/api/sites/agent-preview`, { headers: { Origin: adminUrl } });
  expect(cleanup.ok()).toBe(true);
});

test('protects the admin, recovers from a connection error, and signs in and out', async ({ page, request, server }) => {
  expect((await request.get(`${adminUrl}/api/dashboard`)).status()).toBe(401);
  await page.route('**/api/dashboard', route => route.abort(), { times: 1 });
  await page.goto(adminUrl);
  await expect(page.getByRole('alert')).toHaveText('Could not connect to the workspace.');
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByLabel('Username').fill(server.defaultViewer.username);
  await page.getByLabel('Password').fill(server.defaultViewer.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('That username or password is incorrect.');
  await signIn(page, server.admin);
  await expect(page.getByText('No sites published yet')).toBeVisible();
  await page.reload();
  await expect(dashboard(page)).toBeVisible();
  const crossOrigin = await page.request.post(`${adminUrl}/api/logout`, { headers: { Origin: separateSiteOrigin } });
  expect(crossOrigin.status()).toBe(403);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect((await page.request.get(`${adminUrl}/api/dashboard`)).status()).toBe(401);
});

test('recovers when the dashboard API returns an invalid success response', async ({ page, server }) => {
  await signIn(page, server.admin);
  await page.route('**/api/dashboard', route => route.fulfill({ json: { admin: server.admin.username, sites: null } }), { times: 1 });
  await page.reload();
  await expect(page.getByRole('alert')).toHaveText('Could not connect to the workspace.');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(dashboard(page)).toBeVisible();
});

test('bounds concurrent password checks and shares a check across matching requests', async () => {
  const verify = createAuthenticator({ alice: await hash('correct password', 4) });
  const first = verify('alice', 'correct password');
  const second = verify('alice', 'incorrect password');
  const matching = verify('alice', 'correct password');
  await expect(verify('alice', 'another password')).rejects.toBeInstanceOf(AuthenticationBusyError);
  await expect(Promise.all([first, second, matching])).resolves.toEqual([true, false, true]);
  await expect(verify('alice', 'another password')).resolves.toBe(false);
});

test('browses files, shows progress, generates a URL, copies it, and opens the private file', async ({ browser, request, server }) => {
  const { username, password } = server.defaultViewer;
  const context = await browser.newContext({ httpCredentials: { username, password, origin: siteUrl } });
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: adminUrl });
    const page = await context.newPage();
    await signIn(page, server.admin);
    await page.getByRole('button', { name: 'Publish site' }).click();
    await expect(publishPanel(page).getByRole('alert')).toHaveText('Choose at least one file to upload.');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Browse files' }).click()]);
    await chooser.setFiles([file('notes.txt', 'Private release notes'), file('spare.txt', 'Unused')]);
    await page.getByRole('button', { name: 'Remove spare.txt' }).click();
    await expect(page.getByRole('list', { name: 'Selected files' })).toHaveText(/notes\.txt/);
    const send = Promise.withResolvers<void>();
    await page.route('**/api/sites', async route => { await send.promise; await route.continue(); }, { times: 1 });
    await page.getByRole('button', { name: 'Publish site' }).click();
    try {
      await expect(page.getByRole('progressbar', { name: 'Upload progress' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Publishing…' })).toBeDisabled();
    } finally { send.resolve(); }
    const row = page.locator('.site-row').filter({ hasText: 'Default access' });
    await expect(row).toBeVisible();
    const link = await row.getByRole('link', { name: 'Open' }).getAttribute('href');
    expect(link).toMatch(new RegExp(`${siteUrl}/s/[a-z0-9]{10}/$`));
    expect((await request.get(link!)).status()).toBe(401);
    const wrongViewer = await request.get(link!, { headers: viewerHeaders(server.otherViewer) });
    expect(wrongViewer.status()).toBe(401);
    expect(wrongViewer.headers()['www-authenticate']).toMatch(/^Basic realm=/);
    const copyButton = row.getByRole('button', { name: 'Copy link', exact: true });
    const copiedButton = row.getByRole('button', { name: 'Copied', exact: true });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const copyBounds = await copyButton.boundingBox();
    await copyButton.click();
    await expect(copiedButton).toBeVisible();
    expect(await copiedButton.boundingBox()).toEqual(copyBounds);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    const [popup] = await Promise.all([page.waitForEvent('popup'), row.getByRole('link', { name: 'Open' }).click()]);
    await expect(popup.getByText('Private release notes')).toBeVisible();
  } finally { await context.close(); }
});

test('blocks service worker installation and allows dedicated workers', async ({ page, browser, request, server }) => {
  await signIn(page, server.admin);
  await publish(page, 'worker-check', zip('workers.zip', {
    'index.html': html('Worker check'),
    'service.js': "self.addEventListener('install', () => self.skipWaiting());",
    'dedicated.js': "self.postMessage('ready');",
  }));
  const url = `${siteUrl}/s/worker-check/`;
  const { username, password } = server.defaultViewer;
  const viewer = await browser.newPage({ httpCredentials: { username, password, origin: siteUrl } });
  try {
    const document = await viewer.goto(url);
    expect(document?.headers()['cross-origin-resource-policy']).toBe('same-origin');
    const headers = { ...viewerHeaders(server.defaultViewer), 'Service-Worker': 'script' };
    expect((await request.get(`${url}service.js`, { headers })).status()).toBe(404);

    const result = await viewer.evaluate(async () => {
      const serviceWorkerInstalled = await navigator.serviceWorker.register('service.js').then(() => true, () => false);
      const worker = new Worker('dedicated.js');
      const dedicatedWorker = await new Promise((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = reject;
      }).finally(() => worker.terminate());
      return { serviceWorkerInstalled, dedicatedWorker };
    });
    expect(result).toEqual({ serviceWorkerInstalled: false, dedicatedWorker: 'ready' });
  } finally { await viewer.close(); }
});

test('opens the publisher from the dashboard and carries dropped files into a draft', async ({ page, request, server }) => {
  const redirect = await request.get(adminUrl, { maxRedirects: 0 });
  expect(redirect.status()).toBe(302);
  expect(redirect.headers().location).toBe('/dashboard');
  await signIn(page, server.admin, '/');
  await expect(page).toHaveURL(adminUrl + '/dashboard');
  await page.getByRole('button', { name: 'Publish site' }).press('Enter');
  await expect(page).toHaveURL(adminUrl + '/dashboard/publish');
  await expect(publishPanel(page)).toBeVisible();
  await page.goBack();
  await page.locator('.dropzone').drop({ files: file('draft.txt', 'draft') });
  await expect(page).toHaveURL(adminUrl + '/dashboard/publish');
  await expect(publishPanel(page).getByRole('list', { name: 'Selected files' })).toContainText('draft.txt');
  await page.getByLabel('Link slug').fill('dropped-draft');
  await page.getByRole('button', { name: 'Publish site' }).click();
  await expect(siteRow(page, 'dropped-draft')).toBeVisible();
  expect(await (await request.get(`${siteUrl}/s/dropped-draft/`, { headers: viewerHeaders(server.defaultViewer) })).text()).toBe('draft');
});

test('summarizes the installation and links to sites approaching expiry', async ({ page, server }) => {
  await signIn(page, server.admin);
  const headers = { Origin: adminUrl };
  const slug = 'expiring-overview';
  const settings = { viewers: 'public', publishers: [], expiresAt: new Date(Date.now() + 3600000).toISOString() };
  const created = await page.request.post(`${adminUrl}/api/sites`, { headers, multipart: {
    slug, settings: JSON.stringify(settings), files: file('index.html', 'preview'),
  } });
  expect(created.status()).toBe(201);
  const { sites } = await (await page.request.get(`${adminUrl}/api/dashboard`)).json();
  await page.getByRole('link', { name: 'Dashboard' }).click();
  const overview = page.getByRole('region', { name: 'Site overview' });
  await expect(overview.getByRole('link', { name: /Total sites/ }).locator('strong')).toHaveText(String(sites.length));
  const installation = page.getByRole('region', { name: 'Installation' });
  await expect(installation).toContainText(siteUrl);
  await expect(installation).toContainText('Publishing APIOff');
  await expect(installation).toContainText('MCPEnabled');
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await overview.getByRole('link', { name: /Expiring/ }).click();
  await expect(page.getByRole('combobox', { name: 'Filter sites' })).toHaveText('Expiring in 24 hours');
  await expect(siteRow(page, slug)).toBeVisible();
  await page.request.delete(`${adminUrl}/api/sites/${slug}`, { headers });
});

test('limits recent sites and filters the full directory by URL and access', async ({ page, server }) => {
  await signIn(page, server.admin);
  const headers = { Origin: adminUrl };
  for (let index = 0; index < 6; index++) {
    const response = await page.request.post(`${adminUrl}/api/sites`, { headers, multipart: {
      slug: `directory-${index}`, files: file('index.html', 'preview'),
      settings: JSON.stringify({ viewers: index ? null : 'public', publishers: [], expiresAt: null }),
    } });
    expect(response.status()).toBe(201);
  }
  await page.reload();
  await expect(page.locator('.site-row h3')).toHaveText([5, 4, 3, 2, 1].map(index => `directory-${index}`));
  await page.getByRole('link', { name: 'View all sites' }).click();
  await expect(page).toHaveURL(adminUrl + '/dashboard/sites');
  const search = page.getByLabel('Search sites');
  await search.fill('/S/DIRECTORY-');
  await expect(page.locator('.site-row')).toHaveCount(6);
  await page.getByRole('combobox', { name: 'Filter sites' }).press('Enter');
  await page.getByRole('option', { name: 'Public' }).click();
  await expect(page.locator('.site-row h3')).toHaveText(['directory-0']);
  await search.fill('directory-5');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(search).toHaveValue('');
  await expect((await manage(page, 'directory-0')).getByRole('tab', { name: 'Settings' })).toBeVisible();
});

test('publishes a dropped ZIP, resolves relative assets, and reports slug and archive problems', async ({ page, request, server }) => {
  await signIn(page, server.admin);
  const payload = zip('demo.zip', {
    'dist/index.html': html('Demo site', '<link rel="stylesheet" href="assets/site.css">'),
    'dist/assets/site.css': 'h1{color:purple}', 'dist/sub/index.html': html('Subpage'),
  });
  await page.locator('.dropzone').drop({ files: { name: payload.name, mimeType: payload.mimeType, buffer: payload.buffer } });
  await expect(page.getByRole('list', { name: 'Selected files' })).toHaveText(/demo\.zip/);
  await page.getByLabel('Link slug').fill('Invalid name');
  await page.getByRole('button', { name: 'Publish site' }).click();
  await expect(publishPanel(page).getByRole('alert')).toHaveText(/Use lowercase letters/);
  await page.getByLabel('Link slug').fill('demo-build');
  const url = `${siteUrl}/s/demo-build/`;
  await expect(page.getByText(url, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Publish site' }).click();
  await expect(siteRow(page, 'demo-build')).toContainText('3 files');
  const headers = viewerHeaders(server.defaultViewer);
  const document = await request.get(url, { headers });
  expect(await document.text()).toContain('Demo site');
  const css = await request.get(`${url}assets/site.css`, { headers });
  expect(css.headers()['content-type']).toContain('text/css');
  expect(await css.text()).toBe('h1{color:purple}');
  const sub = await request.get(`${url}sub`, { headers, maxRedirects: 0 });
  expect(sub.status()).toBe(308);
  expect(sub.headers().location).toBe('/s/demo-build/sub/');
  expect(await (await request.get(`${url}sub/`, { headers })).text()).toContain('Subpage');
  expect(document.url()).toBe(`${adminUrl}/s/demo-build/`);

  await picker(page).setInputFiles(file('index.html', html('Unexpected replacement')));
  await page.getByLabel('Link slug').fill('demo-build');
  await page.getByRole('button', { name: 'Publish site' }).click();
  await expect(publishPanel(page).getByRole('alert')).toHaveText('That site URL is already taken.');
  await picker(page).setInputFiles(file('broken.zip', 'not an archive'));
  await page.getByLabel('Link slug').fill('broken-build');
  await page.getByRole('button', { name: 'Publish site' }).click();
  await expect(publishPanel(page).getByRole('alert')).toHaveText(/This ZIP could not be opened/);
  expect((await request.get(`${siteUrl}/s/broken-build/`, { headers })).status()).toBe(404);
  expect(await (await request.get(url, { headers })).text()).toContain('Demo site');
});

test('serves the dashboard and published sites on separate origins when configured', async ({ page, request, server }) => {
  await server.restart(undefined, { siteOrigin: separateSiteOrigin });
  try {
    await signIn(page, server.admin);
    await publish(page, 'separate-origin');
    const path = '/s/separate-origin/';
    const url = `${separateSiteOrigin}${path}`;
    await expect(siteRow(page, 'separate-origin').getByRole('link', { name: 'Open' })).toHaveAttribute('href', url);
    const headers = viewerHeaders(server.defaultViewer);
    expect((await request.get(url, { headers })).status()).toBe(200);
    expect((await request.get(`${adminUrl}${path}`, { headers })).status()).toBe(404);
    expect((await request.get(`${separateSiteOrigin}/api/dashboard`)).status()).toBe(404);
    expect((await request.get(`${separateSiteOrigin}/mcp`)).status()).toBe(404);
  } finally { await server.restart(); }
});

test('adds, merges, and replaces files while keeping the share URL', async ({ page, request, server }) => {
  await signIn(page, server.admin);
  await publish(page, 'revisions', zip('initial.zip', { 'index.html': html('Version one'), 'keep.txt': 'original asset' }));
  const url = `${siteUrl}/s/revisions/`;
  const headers = viewerHeaders(server.defaultViewer);

  let dialog = await manage(page, 'revisions');
  await dialog.getByRole('tab', { name: 'Files', exact: true }).click();
  await dialog.locator('input[type="file"]').setInputFiles(file('keep.txt', 'unexpected overwrite'));
  await dialog.getByRole('button', { name: 'Add files to site' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/keep\.txt already exists/);
  expect(await (await request.get(`${url}keep.txt`, { headers })).text()).toBe('original asset');
  await dialog.locator('input[type="file"]').setInputFiles(file('notes.txt', 'added file'));
  await dialog.getByRole('button', { name: 'Add files to site' }).click();
  await expect(dialog).toBeHidden();
  expect(await (await request.get(`${url}notes.txt`, { headers })).text()).toBe('added file');

  dialog = await manage(page, 'revisions');
  await dialog.getByRole('tab', { name: 'Files', exact: true }).click();
  await dialog.getByRole('radio', { name: /Merge ZIP/ }).check();
  await dialog.locator('input[type="file"]').setInputFiles(file('index.html', 'Wrong upload type'));
  await dialog.getByRole('button', { name: 'Merge ZIP into site' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Choose one ZIP to merge.');
  await dialog.locator('input[type="file"]').setInputFiles(zip('patch.zip', { 'index.html': html('Version two'), 'keep.txt': 'merged asset' }));
  await dialog.getByRole('button', { name: 'Merge ZIP into site' }).click();
  await expect(dialog).toBeHidden();
  expect(await (await request.get(`${url}keep.txt`, { headers })).text()).toBe('merged asset');
  expect(await (await request.get(`${url}notes.txt`, { headers })).text()).toBe('added file');
  expect(await (await request.get(url, { headers })).text()).toContain('Version two');

  dialog = await manage(page, 'revisions');
  await dialog.getByRole('tab', { name: 'Files', exact: true }).click();
  await dialog.getByRole('radio', { name: /Replace site/ }).check();
  await dialog.locator('input[type="file"]').setInputFiles(file('index.html', html('Version three')));
  await dialog.getByRole('button', { name: 'Replace site files' }).click();
  await expect(dialog).toBeHidden();
  await expect(siteRow(page, 'revisions').getByRole('link', { name: 'Open' })).toHaveAttribute('href', url);
  expect((await request.get(`${url}notes.txt`, { headers })).status()).toBe(404);
  expect(await (await request.get(url, { headers })).text()).toContain('Version three');
});

test('makes an existing site public at the same URL and restores viewer checks', async ({ page, request, server }) => {
  await signIn(page, server.admin);
  await publish(page, 'release', zip('release.zip', { 'index.html': html('Release'), 'assets/info.txt': 'Details' }));
  const row = siteRow(page, 'release');
  const url = `${siteUrl}/s/release/`;
  const asset = `${url}assets/info.txt`;
  expect((await request.get(url)).status()).toBe(401);
  let dialog = await manage(page, 'release');
  await dialog.getByRole('combobox', { name: 'Viewer access' }).click();
  await page.getByRole('option', { name: 'Anyone with the link' }).click();
  await expect(dialog.getByText(/without signing in/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Save settings' }).click();
  await expect(row).toContainText('Public');

  const response = await request.get(url);
  expect(response.status()).toBe(200);
  expect(response.headers()['www-authenticate']).toBeUndefined();
  expect(response.headers()['content-security-policy']).toBeTruthy();
  expect(await response.text()).toContain('Release');
  expect((await request.head(asset)).status()).toBe(200);
  expect(await (await request.get(asset)).text()).toBe('Details');
  expect((await request.get(`${adminUrl}/api/dashboard`)).status()).toBe(401);
  expect((await request.post(`${adminUrl}/mcp`, { data: {} })).status()).toBe(401);

  await server.restart();
  expect((await request.get(url)).status()).toBe(200);
  await signIn(page, server.admin);
  dialog = await manage(page, 'release');
  const access = dialog.getByRole('combobox', { name: 'Viewer access' });
  await expect(access).toHaveText('Anyone with the link');
  await access.click();
  await page.getByRole('option', { name: 'Use workspace defaults' }).click();
  await dialog.getByRole('button', { name: 'Save settings' }).click();
  await expect(row).toContainText('Default access');
  expect((await request.get(url)).status()).toBe(401);
  expect((await request.head(asset)).status()).toBe(401);
  expect((await request.get(url, { headers: viewerHeaders(server.defaultViewer) })).status()).toBe(200);
});

test('publishing a public site keeps the next site private by default', async ({ page, request, server }) => {
  await signIn(page, server.admin);
  await publishPanel(page).getByRole('combobox', { name: 'Viewer access' }).click();
  await page.getByRole('option', { name: 'Anyone with the link' }).click();
  await publish(page, 'open-demo');
  await publish(page, 'closed-demo');
  expect((await request.get(`${siteUrl}/s/open-demo/`)).status()).toBe(200);
  expect((await request.get(`${siteUrl}/s/closed-demo/`)).status()).toBe(401);
});

test('stores only hashes, isolates site viewers and revokes cached access on removal', async ({ page, request, server }) => {
  await signIn(page, server.admin);
  const account = 'client';
  const first = 'test-first-password';
  const second = 'test-second-password';
  const headers = (password: string) => ({ Authorization: `Basic ${Buffer.from(`${account}:${password}`).toString('base64')}` });
  const get = async (slug: string, password: string) => (await request.get(`${siteUrl}/s/${slug}/`, { headers: headers(password) })).status();
  await publish(page, 'client-one');
  await publish(page, 'client-two');
  await page.setViewportSize({ width: 390, height: 844 });
  let dialog = await manage(page, 'client-one');
  await dialog.getByRole('tab', { name: 'Accounts' }).click();
  await dialog.getByLabel('Viewer username').fill(account);
  await dialog.getByLabel('Viewer password').fill(first);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const created = page.waitForResponse(`${adminUrl}/api/sites/client-one/accounts`);
  await dialog.getByRole('button', { name: 'Create account' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  await expect(dialog).toBeHidden();
  const index = await readFile(join(server.dataDir, 'sites.json'), 'utf8');
  expect(index).not.toContain(first);
  const sites: { id: string; viewerHashes: Record<string, string> }[] = JSON.parse(index);
  const stored = sites.find(site => site.id === 'client-one')!.viewerHashes[account];
  expect(await compare(first, stored)).toBe(true);
  for (const result of [response, await page.request.get(`${adminUrl}/api/dashboard`)]) {
    const body = await result.text();
    expect(body).not.toContain(first);
    expect(body).not.toContain(stored);
    expect(body).not.toContain('viewerHashes');
  }
  expect(await get('client-one', first)).toBe(200);
  expect(await get('client-two', first)).toBe(401);
  const other = await page.request.post(`${adminUrl}/api/sites/client-two/accounts`, {
    headers: { Origin: adminUrl }, data: { username: account, password: second },
  });
  expect(other.status()).toBe(201);
  await server.restart();
  await signIn(page, server.admin);
  expect(await get('client-two', first)).toBe(401);
  expect(await get('client-two', second)).toBe(200);
  expect(await get('client-one', second)).toBe(401);
  dialog = await manage(page, 'client-one');
  await dialog.getByRole('combobox', { name: 'Viewer access' }).click();
  await page.getByRole('option', { name: 'Choose viewers' }).click();
  await dialog.getByRole('checkbox', { name: server.defaultViewer.username }).uncheck();
  await expect(dialog.getByText(/Nobody can open/)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save settings' }).click();
  await expect(siteRow(page, 'client-one')).toContainText('1 viewer');
  expect((await request.get(`${siteUrl}/s/client-one/`, { headers: viewerHeaders(server.defaultViewer) })).status()).toBe(401);
  expect(await get('client-one', first)).toBe(200);

  dialog = await manage(page, 'client-one');
  await dialog.getByRole('tab', { name: 'Accounts' }).click();
  await dialog.getByRole('button', { name: 'Remove client' }).click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.getByRole('button', { name: 'Remove client' }).click();
  await dialog.getByRole('button', { name: 'Confirm removal' }).click();
  await expect(siteRow(page, 'client-one')).toContainText('No viewers');
  expect(await get('client-one', first)).toBe(401);
  expect(await get('client-two', second)).toBe(200);
  expect(await readFile(join(server.dataDir, 'sites.json'), 'utf8')).not.toContain(stored);
});

test('requires admin access and validates new site accounts without exposing passwords', async ({ page, request, server }) => {
  await signIn(page, server.admin);
  await publish(page, 'account-checks');
  const url = `${adminUrl}/api/sites/account-checks/accounts`;
  const headers = { Origin: adminUrl };
  const data = { username: 'new-viewer', password: 'a-test-password' };
  expect((await request.post(url, { headers, data })).status()).toBe(401);
  expect((await request.delete(`${url}/new-viewer`, { headers })).status()).toBe(401);
  expect((await page.request.post(url, { headers: { Origin: 'https://other.example' }, data })).status()).toBe(403);
  for (const invalid of [{ username: 'bad:name' }, { password: 'short' }, { password: 'ą'.repeat(37) }]) {
    const input = { ...data, ...invalid };
    const response = await page.request.post(url, { headers, data: input });
    expect(response.status()).toBe(400);
    expect(await response.text()).not.toContain(input.password);
  }
  expect((await page.request.post(url, { headers, data: { ...data, username: server.defaultViewer.username } })).status()).toBe(409);
  expect((await page.request.post(url, { headers, data })).status()).toBe(201);
  expect((await page.request.post(url, { headers, data })).status()).toBe(409);
});

test('sets explicit viewers and expiry, persists them on restart, and can restore defaults', async ({ page, request, server }) => {
  await signIn(page, server.admin);
  const publication = page.getByRole('region', { name: 'New publication' });
  await publication.getByRole('combobox', { name: 'Viewer access' }).click();
  await page.getByRole('option', { name: 'Choose viewers' }).click();
  await publication.getByRole('checkbox', { name: server.defaultViewer.username }).uncheck();
  await expect(publication.getByText(/Nobody can open this site/)).toBeVisible();
  await publication.getByRole('checkbox', { name: server.otherViewer.username }).check();
  await publication.getByRole('checkbox', { name: 'Set expiry' }).check();
  const date = publication.getByLabel('Expiry date and time');
  await date.fill(localTime(-3_600_000));
  await picker(page).setInputFiles(file('index.html', html('Private preview')));
  await page.getByLabel('Link slug').fill('private-preview');
  await page.getByRole('button', { name: 'Publish site' }).click();
  await expect(publication.getByRole('alert')).toHaveText('Choose an expiry time in the future.');
  await date.fill(localTime(3_600_000));
  await page.getByRole('button', { name: 'Publish site' }).click();
  const row = siteRow(page, 'private-preview');
  await expect(row).toContainText('1 viewer');
  await expect(row.locator('.expiring time')).toContainText('Expires');
  const url = `${siteUrl}/s/private-preview/`;
  expect((await request.get(url, { headers: viewerHeaders(server.defaultViewer) })).status()).toBe(401);
  expect((await request.get(url, { headers: viewerHeaders(server.otherViewer) })).status()).toBe(200);
  const expiry = await row.locator('time').getAttribute('datetime');

  await server.restart();
  await signIn(page, server.admin);
  await expect(row.locator('time')).toHaveAttribute('datetime', expiry!);
  expect((await request.get(url, { headers: viewerHeaders(server.defaultViewer) })).status()).toBe(401);
  expect(await (await request.get(url, { headers: viewerHeaders(server.otherViewer) })).text()).toContain('Private preview');

  let dialog = await manage(page, 'private-preview');
  const revisedExpiry = localTime(7_200_000);
  await dialog.getByLabel('Expiry date and time').fill(revisedExpiry);
  await dialog.getByRole('button', { name: 'Save settings' }).click();
  await expect(row.locator('time')).toHaveAttribute('datetime', new Date(revisedExpiry).toISOString());

  dialog = await manage(page, 'private-preview');
  await dialog.getByRole('combobox', { name: 'Viewer access' }).click();
  await page.getByRole('option', { name: 'Use workspace defaults' }).click();
  await dialog.getByRole('checkbox', { name: 'Set expiry' }).uncheck();
  await dialog.getByRole('button', { name: 'Save settings' }).click();
  await expect(row).toContainText('Default access');
  await expect(row.locator('time')).toHaveCount(0);
  expect((await request.get(url, { headers: viewerHeaders(server.defaultViewer) })).status()).toBe(200);
  expect((await request.get(url, { headers: viewerHeaders(server.otherViewer) })).status()).toBe(401);
});

test('highlights a site when it enters the expiry warning window', async ({ page, server }) => {
  const start = Date.now();
  const warningDelay = 60_000;
  const expiry = new Date(start + expiryWarningMs + warningDelay).toISOString();
  await page.clock.install({ time: start });
  await signIn(page, server.admin);
  await publish(page, 'expiring-soon');
  const updated = await page.request.patch(`${adminUrl}/api/sites/expiring-soon`, {
    headers: { Origin: adminUrl }, data: { viewers: null, publishers: [], expiresAt: expiry },
  });
  expect(updated.ok()).toBe(true);

  await page.reload();
  const row = siteRow(page, 'expiring-soon');
  await expect(row.locator('time')).toHaveAttribute('datetime', expiry);
  await expect(row.locator('.expiring')).toHaveCount(0);
  await page.clock.fastForward(warningDelay + 1000);
  await expect(row.locator('.expiring time')).toHaveAttribute('datetime', expiry);
});

test('expires the share link and reclaims its files automatically', async ({ page, request, server }) => {
  await signIn(page, server.admin);
  const revisions = join(server.dataDir, 'revisions');
  const before = await readdir(revisions);
  await publish(page, 'temporary');
  const expiry = new Date(Date.now() + 3000).toISOString();
  const updated = await page.request.patch(`${adminUrl}/api/sites/temporary`, {
    headers: { Origin: adminUrl }, data: { viewers: null, publishers: [], expiresAt: expiry },
  });
  expect(updated.ok()).toBe(true);
  await page.reload();
  const row = siteRow(page, 'temporary');
  await expect(row.locator('time')).toHaveAttribute('datetime', expiry);
  const url = `${siteUrl}/s/temporary/`;
  const headers = viewerHeaders(server.defaultViewer);
  expect((await request.get(url, { headers })).status()).toBe(200);
  await expect(row).toHaveCount(0, { timeout: 7000 });
  expect((await request.get(url, { headers })).status()).toBe(404);
  await expect.poll(async () => (await readdir(revisions)).sort(), { timeout: 9000 }).toEqual(before.sort());
});

test('creates a scoped token in the dashboard and only shows the secret once', async ({ page, server }) => {
  await server.restart(undefined, { publishing: true, mcpDisabled: true });
  await signIn(page, server.admin);
  await publish(page, 'token-demo');
  let dialog = await manage(page, 'token-demo');
  await dialog.getByRole('checkbox', { name: server.publisher.username }).check();
  await dialog.getByRole('button', { name: 'Save settings' }).click();
  await expect(dialog).toBeHidden();
  dialog = await manage(page, 'token-demo');
  await dialog.getByRole('tab', { name: 'Tokens' }).click();
  await dialog.getByLabel('Token name').fill('Review pipeline');
  await dialog.getByRole('button', { name: 'Create token' }).click();
  await expect(dialog.locator('code')).toHaveText(/^gs_[\w-]{43}$/);
  await page.keyboard.press('Escape');
  dialog = await manage(page, 'token-demo');
  await dialog.getByRole('tab', { name: 'Tokens' }).click();
  await expect(dialog.getByText('Review pipeline', { exact: false })).toBeVisible();
  await expect(dialog.locator('code')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Revoke' }).click();
  await expect(dialog.getByText('Review pipeline', { exact: false })).toHaveCount(0);
});

test('disabling a site blocks viewers and deployments across restart until restored', async ({ page, request, server }) => {
  const slug = 'paused-demo';
  const url = `${siteUrl}/s/${slug}/`;
  const availability = `${adminUrl}/api/sites/${slug}/availability`;
  const headers = { Origin: adminUrl };
  await server.restart(undefined, { publishing: true });
  try {
    await signIn(page, server.admin);
    await publishPanel(page).getByText('MCP publisher access').click();
    await publishPanel(page).getByRole('checkbox', { name: server.publisher.username }).check();
    await publishPanel(page).getByRole('combobox', { name: 'Viewer access' }).click();
    await page.getByRole('option', { name: 'Anyone with the link' }).click();
    await publish(page, slug, zip('site.zip', { 'index.html': 'live', 'asset.txt': 'asset' }));
    const toggle = siteRow(page, slug).getByRole('switch', { name: `Enable ${slug}` });
    await expect(toggle).toBeChecked();
    expect((await request.patch(availability, { headers, data: { enabled: false } })).status()).toBe(401);
    expect((await page.request.patch(availability, { headers, data: { enabled: 'false' } })).status()).toBe(400);
    await toggle.press('Space');
    await expect(toggle).not.toBeChecked();
    await expect(siteRow(page, slug)).toContainText('Disabled');
    expect((await request.get(url)).status()).toBe(404);
    expect((await request.head(url)).status()).toBe(404);
    expect((await request.get(url + 'asset.txt', { headers: viewerHeaders(server.defaultViewer) })).status()).toBe(404);
    expect((await request.post(`${adminUrl}/api/v1/sites/${slug}/deployments`, { headers: viewerHeaders(server.publisher) })).status()).toBe(403);
    await server.restart();
    await signIn(page, server.admin);
    await page.goto(adminUrl + '/dashboard/sites?filter=disabled');
    await expect(toggle).not.toBeChecked();
    expect((await request.get(url)).status()).toBe(404);
    await toggle.click();
    await expect(siteRow(page, slug)).toHaveCount(0);
    expect(await (await request.get(url)).text()).toBe('live');
    expect(await (await request.get(url + 'asset.txt')).text()).toBe('asset');
    await page.request.delete(`${adminUrl}/api/sites/${slug}`, { headers });
  } finally { await server.restart(); }
});

test('scopes MCP publishing to named grants and revokes access immediately', async ({ page, request, server }) => {
  await signIn(page, server.admin);
  const publication = page.getByRole('region', { name: 'New publication' });
  await publication.getByText('MCP publisher access').click();
  await publication.getByRole('checkbox', { name: server.publisher.username }).check();
  await publication.getByText('Site security', { exact: true }).click();
  await publication.getByLabel('Allowed connections').fill('https://releases.example');
  await publish(page, 'mcp-release');
  await publish(page, 'mcp-ungranted');
  const endpoint = new URL('/mcp', adminUrl);
  expect((await request.post(endpoint.toString(), { data: {} })).status()).toBe(401);
  const forbiddenPolicyChange = await request.patch(`${adminUrl}/api/sites/mcp-release/security`, {
    headers: { Origin: adminUrl, ...viewerHeaders(server.publisher) },
    data: { mode: 'report-only', connections: [], webAssembly: false, javaScriptEvaluation: false, crossOriginIsolation: false },
  });
  expect(forbiddenPolicyChange.status()).toBe(401);

  const client = new Client({ name: 'glowshare-e2e', version: '1.0.0' });
  const other = new Client({ name: 'ungranted-publisher', version: '1.0.0' });
  const connect = (client: Client, account: { header: string }) => client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: viewerHeaders(account) } }));
  const publishTo = (client: Client, siteId: string) => client.callTool({ name: 'publish_files', arguments: {
    siteId, mode: 'replace', files: [{ name: 'index.html', base64: Buffer.from(html('MCP release')).toString('base64') }],
  } });

  try {
    await connect(client, server.publisher);
    expect(client.getServerVersion()?.version).toBe(packageJson.version);
    await connect(other, server.otherPublisher);
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['list_sites', 'publish_files']);
    const matches = await client.callTool({ name: 'list_sites' });
    expect(matches.structuredContent).toEqual({ sites: [{ id: 'mcp-release', url: `${siteUrl}/s/mcp-release/`, expiresAt: null }] });
    expect((await other.callTool({ name: 'list_sites' })).structuredContent).toEqual({ sites: [] });
    expect((await publishTo(other, 'mcp-release')).isError).toBe(true);
    expect((await publishTo(client, 'mcp-ungranted')).isError).toBe(true);
    expect((await publishTo(client, 'mcp-release')).structuredContent).toMatchObject({ id: 'mcp-release', files: 1 });
    const headers = viewerHeaders(server.defaultViewer);
    const released = await request.get(`${siteUrl}/s/mcp-release/`, { headers });
    expect(await released.text()).toContain('MCP release');
    expect(released.headers()['content-security-policy']).toContain('https://releases.example');

    const toggle = siteRow(page, 'mcp-release').getByRole('switch');
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    expect((await request.get(`${siteUrl}/s/mcp-release/`, { headers })).status()).toBe(404);
    expect((await client.callTool({ name: 'list_sites' })).structuredContent).toEqual({ sites: [] });
    expect((await publishTo(client, 'mcp-release')).isError).toBe(true);
    await toggle.click();
    await expect(toggle).toBeChecked();

    const dialog = await manage(page, 'mcp-release');
    await dialog.getByRole('checkbox', { name: server.publisher.username }).uncheck();
    await dialog.getByRole('button', { name: 'Save settings' }).click();
    await expect(dialog).toBeHidden();
    expect((await client.callTool({ name: 'list_sites' })).structuredContent).toEqual({ sites: [] });
    expect((await publishTo(client, 'mcp-release')).isError).toBe(true);
  } finally { await Promise.all([client.close(), other.close()]); }
});

test('can disable MCP and keep dashboard publishing available', async ({ page, request, server }) => {
  await server.restart(undefined, { mcpDisabled: true });
  try {
    const endpoint = `${adminUrl}/mcp`;
    const headers = viewerHeaders(server.publisher);
    expect((await request.get(endpoint, { headers })).status()).toBe(404);
    expect((await request.post(endpoint, { headers, data: {} })).status()).toBe(404);
    await signIn(page, server.admin);
    await expect(page.getByText('MCP publisher access')).toHaveCount(0);
    await publish(page, 'dashboard-only');
    const share = await request.get(`${siteUrl}/s/dashboard-only/`, { headers: viewerHeaders(server.defaultViewer) });
    expect(share.status()).toBe(200);
  } finally { await server.restart(); }
});

test('works at a mobile width and allows cancelling or confirming site deletion', async ({ page, request, server }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, server.admin);
  await publish(page, 'mobile-preview');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  let dialog = await manage(page, 'mobile-preview');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  dialog = await manage(page, 'mobile-preview');
  await dialog.getByRole('button', { name: 'Delete site' }).click();
  let confirmation = page.getByRole('alertdialog', { name: 'Delete site?' });
  await expect(confirmation.getByRole('button', { name: 'Keep site' })).toBeFocused();
  await confirmation.getByRole('button', { name: 'Keep site' }).click();
  await expect(dialog).toBeVisible();
  const url = `${siteUrl}/s/mobile-preview/`;
  const headers = viewerHeaders(server.defaultViewer);
  expect((await request.get(url, { headers })).status()).toBe(200);
  await dialog.getByRole('button', { name: 'Delete site' }).click();
  confirmation = page.getByRole('alertdialog', { name: 'Delete site?' });
  await confirmation.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(siteRow(page, 'mobile-preview')).toHaveCount(0);
  expect((await request.get(url, { headers })).status()).toBe(404);
  await page.reload();
  await expect(siteRow(page, 'mobile-preview')).toHaveCount(0);
});

test('allows only listed HTTPS and WSS connections on the configured site', async ({ page, browser, server, request }) => {
  const stop = await startConnectionService();
  const { username, password } = server.defaultViewer;
  const context = await browser.newContext({ ignoreHTTPSErrors: true, httpCredentials: { username, password, origin: siteUrl } });
  try {
    const probe = file('index.html', html('Connection check', `
      <p id="tracker"></p><p id="other-tracker"></p><p id="room"></p><p id="other-room"></p>
      <script>
        for (const [id, url] of ${JSON.stringify([['tracker', trackerOrigin], ['other-tracker', unlistedTrackerOrigin]])}) {
          const socket = new WebSocket(url);
          socket.onmessage = event => document.getElementById(id).textContent = event.data;
          socket.onerror = () => document.getElementById(id).textContent = 'blocked';
        }
        for (const [id, url] of ${JSON.stringify([['room', roomOrigin], ['other-room', unlistedRoomOrigin]])}) {
          fetch(url).then(response => response.text()).then(text => {
            document.getElementById(id).textContent = text;
          }).catch(() => { document.getElementById(id).textContent = 'blocked'; });
        }
      </script>`));
    await signIn(page, server.admin);
    await publish(page, 'secure-sibling', probe);

    const publication = page.getByRole('region', { name: 'New publication' });
    await publication.getByText('Site security', { exact: true }).click();
    await expect(publication.getByRole('radio', { name: 'Enforce' })).toBeChecked();
    await publication.getByLabel('Allowed connections').fill('https://*.example.com');
    await picker(page).setInputFiles(probe);
    await page.getByLabel('Link slug').fill('online-game');
    await page.getByRole('button', { name: 'Publish site' }).click();
    await expect(publication.getByRole('alert')).toContainText('no paths, credentials, or wildcards');
    await publication.getByLabel('Allowed connections').fill(`${trackerOrigin}/\n${roomOrigin}\n${roomOrigin}/`);
    await page.getByRole('button', { name: 'Publish site' }).click();
    await expect(siteRow(page, 'online-game')).toBeVisible();

    const viewer = await context.newPage();
    const game = `${siteUrl}/s/online-game/`;
    await viewer.goto(game);
    await expect(viewer.locator('#tracker')).toHaveText('tracker ready');
    await expect(viewer.locator('#room')).toHaveText('room ready');
    await expect(viewer.locator('#other-tracker')).toHaveText('blocked');
    await expect(viewer.locator('#other-room')).toHaveText('blocked');
    const head = await request.head(game, { headers: viewerHeaders(server.defaultViewer) });
    const policy = head.headers()['content-security-policy'];
    expect(policy).toContain(`connect-src 'self' ${trackerOrigin} ${roomOrigin};`);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain('wasm-unsafe-eval');
    expect(head.headers()).toMatchObject({ 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    const admin = await request.head(adminUrl);
    expect(admin.headers()['content-security-policy']).toContain("default-src 'self'");
    expect(admin.headers()['content-security-policy']).not.toContain(trackerOrigin);

    await viewer.goto(`${siteUrl}/s/secure-sibling/`);
    await expect(viewer.locator('#tracker')).toHaveText('blocked');
    await expect(viewer.locator('#room')).toHaveText('blocked');
    const dialog = await manageSecurity(page, 'online-game');
    await expect(dialog.getByLabel('Allowed connections')).toHaveValue(`${trackerOrigin}\n${roomOrigin}`);
    await dialog.getByLabel('Allowed connections').fill(`${trackerOrigin}/tracker`);
    await dialog.getByRole('button', { name: 'Save security' }).click();
    await expect(dialog.getByRole('alert')).toContainText('no paths, credentials, or wildcards');
    await dialog.getByLabel('Allowed connections').clear();
    await dialog.getByRole('button', { name: 'Save security' }).click();
    await expect(dialog).toBeHidden();
    await viewer.goto(game);
    await expect(viewer.locator('#tracker')).toHaveText('blocked');
    await expect(viewer.locator('#room')).toHaveText('blocked');
  } finally {
    await context.close();
    await stop();
  }
});

test('preserves legacy sites in report-only mode until the admin enables enforcement', async ({ page, browser, server }) => {
  await signIn(page, server.admin);
  const probe = file('index.html', html('Policy preview', `
    <style>#result { color: rebeccapurple }</style>
    <p id="result">Ready</p><p id="violation"></p>
    <button onclick="document.getElementById('result').textContent = 'Ran'">Run inline handler</button>
    <script>document.addEventListener('securitypolicyviolation', event => {
      document.getElementById('violation').textContent = event.disposition;
    });</script>`));
  await publish(page, 'legacy-build', probe);
  await server.restart(async () => {
    const path = join(server.dataDir, 'sites.json');
    const records: { id: string; security?: unknown; viewerHashes?: unknown; enabled?: boolean }[] = JSON.parse(await readFile(path, 'utf8'));
    const legacy = records.find(site => site.id === 'legacy-build')!;
    delete legacy.security;
    delete legacy.viewerHashes;
    delete legacy.enabled;
    await writeFile(path, JSON.stringify(records));
  });
  await signIn(page, server.admin);
  const { username, password } = server.defaultViewer;
  const viewer = await browser.newPage({ httpCredentials: { username, password, origin: siteUrl } });
  try {
    const url = `${siteUrl}/s/legacy-build/`;
    const report = await viewer.goto(url);
    expect(report?.headers()['content-security-policy-report-only']).toContain("script-src 'self'");
    expect(report?.headers()['content-security-policy']).toBeUndefined();
    await viewer.getByRole('button', { name: 'Run inline handler' }).click();
    await expect(viewer.locator('#result')).toHaveText('Ran');
    await expect(viewer.locator('#violation')).toHaveText('report');

    let dialog = await manageSecurity(page, 'legacy-build');
    await expect(dialog.getByRole('radio', { name: 'Report only' })).toBeChecked();
    await dialog.getByRole('radio', { name: 'Enforce' }).check();
    await dialog.getByRole('button', { name: 'Save security' }).click();
    await expect(dialog).toBeHidden();
    const enforced = await viewer.reload();
    expect(enforced?.headers()['content-security-policy-report-only']).toBeUndefined();
    await viewer.getByRole('button', { name: 'Run inline handler' }).click();
    await expect(viewer.locator('#violation')).toHaveText('enforce');
    await expect(viewer.locator('#result')).toHaveText('Ready');
    await expect(viewer.locator('#result')).toHaveCSS('color', 'rgb(102, 51, 153)');

    dialog = await manageSecurity(page, 'legacy-build');
    await dialog.getByRole('radio', { name: 'Report only' }).check();
    await dialog.getByRole('button', { name: 'Save security' }).click();
    await expect(dialog).toBeHidden();
    await viewer.reload();
    await viewer.getByRole('button', { name: 'Run inline handler' }).click();
    await expect(viewer.locator('#result')).toHaveText('Ran');
  } finally { await viewer.close(); }
});

test('scopes WebAssembly, JavaScript evaluation, and cross-origin isolation to saved site settings', async ({ page, browser, server }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, server.admin);
  const probe = file('index.html', html('WebAssembly probe', `
    <p id="wasm"></p><p id="eval"></p>
    <script>
      try {
        new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
        document.getElementById('wasm').textContent = 'compiled';
      } catch { document.getElementById('wasm').textContent = 'blocked'; }
      try {
        new Function('return 1')();
        document.getElementById('eval').textContent = 'allowed';
      } catch { document.getElementById('eval').textContent = 'blocked'; }
    </script>`));
  await publish(page, 'wasm-build', probe);
  const { username, password } = server.defaultViewer;
  const viewer = await browser.newPage({ httpCredentials: { username, password, origin: siteUrl } });
  try {
    await viewer.goto(`${siteUrl}/s/wasm-build/`);
    await expect(viewer.locator('#wasm')).toHaveText('blocked');
    expect(await viewer.evaluate(() => crossOriginIsolated)).toBe(false);

    let dialog = await manageSecurity(page, 'wasm-build');
    expect(await dialog.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(362);
    await expect(dialog.getByRole('checkbox', { name: 'Enable cross-origin isolation' })).not.toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Allow JavaScript evaluation' })).not.toBeChecked();
    await dialog.getByRole('checkbox', { name: 'Allow WebAssembly' }).check();
    await dialog.getByRole('button', { name: 'Save security' }).click();
    await expect(dialog).toBeHidden();
    await viewer.reload();
    await expect(viewer.locator('#wasm')).toHaveText('compiled');
    await expect(viewer.locator('#eval')).toHaveText('blocked');
    expect(await viewer.evaluate(() => crossOriginIsolated)).toBe(false);

    dialog = await manageSecurity(page, 'wasm-build');
    await dialog.getByRole('checkbox', { name: 'Allow JavaScript evaluation' }).check();
    await expect(dialog.getByRole('checkbox', { name: 'Allow WebAssembly' })).toBeDisabled();
    await dialog.getByRole('checkbox', { name: 'Enable cross-origin isolation' }).check();
    await dialog.getByRole('button', { name: 'Save security' }).click();
    await expect(dialog).toBeHidden();
    await server.restart();
    const response = await viewer.reload();
    expect(response?.headers()['cross-origin-opener-policy']).toBe('same-origin');
    expect(response?.headers()['cross-origin-embedder-policy']).toBe('require-corp');
    expect(await viewer.evaluate(() => crossOriginIsolated)).toBe(true);
    await expect(viewer.locator('#wasm')).toHaveText('compiled');
    await expect(viewer.locator('#eval')).toHaveText('allowed');

    await signIn(page, server.admin);
    dialog = await manageSecurity(page, 'wasm-build');
    await expect(dialog.getByRole('checkbox', { name: 'Allow WebAssembly' })).toBeChecked();
    await dialog.getByRole('checkbox', { name: 'Allow JavaScript evaluation' }).uncheck();
    await dialog.getByRole('checkbox', { name: 'Enable cross-origin isolation' }).uncheck();
    await dialog.getByRole('button', { name: 'Save security' }).click();
    await expect(dialog).toBeHidden();
    await viewer.reload();
    await expect(viewer.locator('#wasm')).toHaveText('compiled');
    await expect(viewer.locator('#eval')).toHaveText('blocked');
    expect(await viewer.evaluate(() => crossOriginIsolated)).toBe(false);
  } finally { await viewer.close(); }
});
