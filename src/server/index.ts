import { access } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { loadAuth } from './auth.ts';
import { readConfig } from './config.ts';
import { Deployments } from './deployments.ts';
import { Storage } from './storage.ts';

const config = readConfig();
await access('dist/index.html').catch(() => { throw new Error('Admin build missing. Run npm run build.'); });
const auth = await loadAuth(config.authFile, config.bootstrapAdmin);
const storage = new Storage(config.dataDir, config.siteOrigin.origin);
await storage.initialize();
const deployments = config.publishingEnabled ? new Deployments(config.dataDir, storage, auth.publishers) : undefined;
await deployments?.initialize();
const app = createApp(config, auth, storage, deployments);

serve({
  fetch: (request, { incoming }) => app.fetch(request, { remoteAddress: incoming.socket.remoteAddress }),
  port: config.port,
  hostname: config.bind,
}, () => {
  console.log(`Admin      ${config.adminOrigin.origin}/`);
  console.log(`Sites      ${config.siteOrigin.origin}/s/<site-id>/`);
  if (config.mcpEnabled) console.log(`MCP        ${config.adminOrigin.origin}/mcp`);
}).on('error', error => {
  console.error(`Could not bind GlowShare to ${config.bind}:${config.port}.`, error.message);
  process.exitCode = 1;
});

let cleaning = false;
async function cleanExpired() {
  if (cleaning) return;
  cleaning = true;
  try { await storage.cleanExpired(); await deployments?.cleanup(); }
  catch (error) { console.error('Site cleanup failed.', error); }
  finally { cleaning = false; }
}

setInterval(() => { void cleanExpired(); }, config.cleanupIntervalMs).unref();
