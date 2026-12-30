import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test as base } from '@playwright/test';
import { hash } from 'bcryptjs';
import { readConfig } from '../src/server/config.ts';

const testEnvironment = { PORT: '4522' };
const config = readConfig(testEnvironment);
export const adminUrl = config.adminOrigin.origin;
export const siteUrl = config.siteOrigin.origin;

function account(username: string) {
  const password = randomBytes(12).toString('base64url');
  return { username, password, header: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` };
}

export const test = base.extend<{}, { server: Awaited<ReturnType<typeof makeServer>> }>({
  // oxlint-disable-next-line eslint/no-empty-pattern -- This Playwright fixture has no fixture dependencies.
  server: [async ({}, use) => {
    const server = await makeServer();
    try { await server.start(); await use(server); }
    finally { await server.dispose(); }
  }, { scope: 'worker' }],
});

async function makeServer() {
  await mkdir('.local', { recursive: true });
  const root = await mkdtemp(resolve('.local/e2e-'));
  const admin = account('administrator');
  const defaultViewer = account('alice');
  const otherViewer = account('bob');
  const publisher = account('release-bot');
  const otherPublisher = account('other-bot');
  const authFile = join(root, 'auth.json');
  const dataDir = join(root, 'sites');
  await writeFile(authFile, JSON.stringify({
    admins: { [admin.username]: await hash(admin.password, 4) },
    viewers: { [defaultViewer.username]: await hash(defaultViewer.password, 4), [otherViewer.username]: await hash(otherViewer.password, 4) },
    defaultViewers: [defaultViewer.username],
    publishers: { [publisher.username]: await hash(publisher.password, 4), [otherPublisher.username]: await hash(otherPublisher.password, 4) },
  }));
  let child: ChildProcess | undefined;

  async function start({ trustProxy = false, siteOrigin, mcpDisabled, publishing = false }: {
    trustProxy?: boolean; siteOrigin?: string; mcpDisabled?: boolean; publishing?: boolean;
  } = {}) {
    let output = '';
    let startupError: Error | undefined;
    const processOptions = {
      env: {
        ...process.env, ...testEnvironment, GS_TRUST_PROXY: String(trustProxy),
        HOST: config.bind, GS_ADMIN_ORIGIN: adminUrl, GS_SITE_ORIGIN: siteOrigin,
        GS_PUBLISHING_API: String(publishing), GS_MCP_DISABLED: mcpDisabled?.toString(), GS_AUTH_FILE: authFile, GS_DATA_DIR: dataDir,
      },
      windowsHide: true,
    };
    child = spawn(process.execPath, ['src/server/index.ts'], processOptions);
    child.on('error', error => { startupError = error; });
    child.stdout!.on('data', data => { output += String(data); });
    child.stderr!.on('data', data => { output += String(data); });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (startupError || child.exitCode !== null) break;
      if (output.includes(`Admin      ${adminUrl}/`) && (await fetch(`${adminUrl}/health`).catch(() => null))?.ok) return;
      await setTimeout(75);
    }
    throw new Error(`GlowShare test server did not start. ${startupError?.message ?? ''}\n${output}`);
  }

  async function stop() {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }

  return { admin, defaultViewer, otherViewer, publisher, otherPublisher, dataDir, start, restart: async (whileStopped?: () => Promise<void>, options?: Parameters<typeof start>[0]) => {
    await stop();
    await whileStopped?.();
    await start(options);
  },
    dispose: async () => { await stop(); await rm(root, { recursive: true, force: true, maxRetries: 2 }); } };
}
