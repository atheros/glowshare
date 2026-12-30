import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { hash } from 'bcryptjs';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { contentType, lookup } from 'mime-types';
import { z } from 'zod';
import { defaultSiteSecurity, publishSlugSchema, siteSettingsSchema, siteSlugSchema, updateModeSchema, uploadLimit } from '../shared/contracts.ts';
import { accountName, AuthenticationBusyError, basicCredentials, createAuthenticator, createPasswordVerifier, Sessions, type AuthConfig } from './auth.ts';
import type { readConfig } from './config.ts';
import { tokenInput } from './tokens.ts';
import type { Deployments } from './deployments.ts';
import { PublishError, safePath } from './files.ts';
import { handleMcp } from './mcp.ts';
import { createRateLimit, rateLimitClient, RateLimited, rateLimits } from './rate-limit.ts';
import { contentPolicy, maxHashedHtmlBytes, parseSiteSecurity } from './security.ts';
import type { Storage, StoredSite } from './storage.ts';

type Config = ReturnType<typeof readConfig>;
type AppEnv = {
  Bindings: { remoteAddress?: string };
  Variables: { admin: string; publisher: string; tokenId?: string; rateClient: string | null };
};

const loginSchema = z.strictObject({ username: z.string().min(1).max(64), password: z.string().min(1).max(72) });
const siteAccountSchema = z.strictObject({
  username: accountName,
  password: z.string().min(12).refine(password => Buffer.byteLength(password) <= 72 && !!password.trim()),
});
const assetNameSchema = z.string().regex(/^[\w.-]+\.(?:css|js|woff2?)$/);
const formLimit = bodyLimit({ maxSize: uploadLimit + 1024 ** 2, onError: c => c.json({ error: 'The upload exceeds 128 MiB.' }, 413) });
const smallBody = bodyLimit({ maxSize: 32_768, onError: c => c.json({ error: 'The request is too large.' }, 413) });

function parseJson(value: string | File) {
  if (typeof value !== 'string') throw new PublishError('The request contains invalid JSON.');
  try { return JSON.parse(value); }
  catch { throw new PublishError('The request contains invalid JSON.'); }
}

async function uploadForm(c: Context<AppEnv>) {
  const form = await c.req.raw.formData().catch(() => { throw new PublishError('The upload could not be read. Choose the files and try again.'); });
  const uploads = form.getAll('files').filter(file => typeof file !== 'string').map(file => ({
    name: file.name, bytes: file.size, open: async () => Readable.from(file.stream()),
  }));
  return { form, uploads };
}

function fileResponse(c: Context<AppEnv>, name: string, bytes: number, body: ReadableStream | Uint8Array<ArrayBuffer> | null) {
  const mime = lookup(name) || 'application/octet-stream';
  return c.newResponse(body, 200, { 'Content-Type': contentType(mime) || mime, 'Content-Length': String(bytes) });
}

export function createApp(config: Config, auth: AuthConfig, storage: Storage, deployments?: Deployments) {
  const app = new Hono<AppEnv>();
  const sessions = new Sessions();
  const verifyAdmin = createAuthenticator(auth.admins);
  const verifyViewer = createPasswordVerifier();
  const dashboardRate = createRateLimit(rateLimits.dashboard);
  const publishedRate = createRateLimit(rateLimits.published);
  const loginRate = createRateLimit(rateLimits.login);
  const viewerAuthRate = createRateLimit(rateLimits.basicAuth);
  const https = config.adminOrigin.protocol === 'https:';
  const cookie = https ? '__Host-qp_session' : 'qp_session';
  const cookieOptions = { httpOnly: true, secure: https, sameSite: 'Strict' as const, path: '/' };
  const dashboardPath = resolve('dist/index.html');
  let uploadInProgress = false;
  const limitUploads = createMiddleware<AppEnv>(async (c, next) => {
    if (uploadInProgress) return c.json({ error: 'An upload is already in progress. Try again shortly.' }, 503, { 'Retry-After': '2' });
    uploadInProgress = true;
    try { await next(); }
    finally { uploadInProgress = false; }
  });

  const settingsSchema = siteSettingsSchema
    .refine(({ viewers }) => !Array.isArray(viewers) || viewers.every(name => Object.hasOwn(auth.viewers, name)), 'One selected viewer is no longer configured.')
    .refine(({ publishers }) => !publishers.some(name => !Object.hasOwn(auth.publishers, name)), 'One selected publisher is no longer configured.')
    .refine(({ expiresAt }) => !expiresAt || Date.parse(expiresAt) > Date.now(), 'Choose an expiry time in the future.')
    .transform(({ viewers, publishers, expiresAt }) => ({
      viewers: Array.isArray(viewers) ? [...new Set(viewers)] : viewers, publishers: [...new Set(publishers)], expiresAt,
    }));

  function settings(input: unknown) {
    const parsed = settingsSchema.safeParse(input);
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0];
    throw new PublishError(issue.code === 'custom' ? issue.message : 'Check the access settings and expiry time.');
  }

  app.onError((error, c) => {
    if (error instanceof RateLimited) {
      return c.json({ error: error.message }, 429, { 'Retry-After': String(error.retryAfter) });
    }
    if (error instanceof AuthenticationBusyError) {
      return c.json({ error: 'Sign-in is busy. Try again shortly.' }, 503, { 'Retry-After': '2' });
    }
    if (error instanceof PublishError) return c.json({ error: error.message }, error.status);
    console.error(error);
    return c.json({ error: 'Something went wrong. Try again.' }, 500);
  });

  app.use('*', async (c, next) => {
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    const host = c.req.header('host')?.toLowerCase();
    const path = new URL(c.req.url).pathname;
    const adminHost = host === config.adminOrigin.host;
    const siteHost = host === config.siteOrigin.host;
    if (!adminHost && !siteHost) return c.notFound();
    const sitePath = path.startsWith('/s/');
    const publishedRequest = siteHost && (!adminHost || sitePath);
    const origin = publishedRequest ? config.siteOrigin : config.adminOrigin;
    const client = rateLimitClient(c.env?.remoteAddress, {
      forwardedFor: config.trustProxy ? c.req.header('x-forwarded-for') : undefined,
      exemptLoopback: !config.trustProxy && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname),
    });
    c.set('rateClient', client);
    if (origin.protocol === 'https:') c.header('Strict-Transport-Security', 'max-age=31536000');
    if (publishedRequest) {
      c.header('Cross-Origin-Resource-Policy', 'same-origin');
      publishedRate(client);
      if (c.req.header('Service-Worker') === 'script' || c.req.header('Sec-Fetch-Dest') === 'serviceworker') return c.notFound();
      if (sitePath && ['GET', 'HEAD'].includes(c.req.method)) return serveSite(c, path);
      return c.notFound();
    }
    c.header('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (path !== '/health') dashboardRate(client);
    if (path.startsWith('/api/v1/')) {
      if (!deployments) return c.notFound();
      if (c.req.header('origin') && c.req.header('origin') !== config.adminOrigin.origin) return c.notFound();
      return next();
    }
    if (path.startsWith('/api/') && !['GET', 'HEAD'].includes(c.req.method) && c.req.header('origin') !== config.adminOrigin.origin) {
      return c.json({ error: 'The request origin was rejected.' }, 403);
    }
    await next();
  });

  function canView(c: Context<AppEnv>, site: StoredSite) {
    if (site.viewers === 'public') return true;
    const credentials = basicCredentials(c.req.header('authorization'));
    if (!credentials) return false;
    const { name, password } = credentials;
    const beforeCompare = () => viewerAuthRate(c.get('rateClient'));
    if (Object.hasOwn(site.viewerHashes, name)) return verifyViewer(site.viewerHashes[name], password, beforeCompare);
    if (!(site.viewers ?? auth.defaultViewers).includes(name) || !Object.hasOwn(auth.viewers, name)) return false;
    return verifyViewer(auth.viewers[name], password, beforeCompare);
  }

  async function serveSite(c: Context<AppEnv>, pathname: string) {
    const [, , id, ...segments] = pathname.split('/');
    if (!siteSlugSchema.safeParse(id).success) return c.notFound();
    const trailingSlash = pathname.endsWith('/');
    if (trailingSlash) segments.pop();
    let path = '';
    if (segments.length) {
      try {
        const decoded = segments.map(segment => decodeURIComponent(segment));
        if (decoded.some(segment => segment.includes('/'))) return c.notFound();
        path = safePath(decoded.join('/'));
      } catch { return c.notFound(); }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const site = storage.find(id);
      if (!site?.enabled) return c.notFound();
      const proof = c.req.header('X-GlowShare-Proof');
      const probing = proof && c.req.method === 'HEAD' && pathname === `/s/${id}/` && deployments?.verify(site, proof);
      if (!probing && !await canView(c, site)) {
        c.header('WWW-Authenticate', `Basic realm="GlowShare: ${id}", charset="UTF-8"`);
        return c.text('Sign in with a viewer account that has access to this site.', 401);
      }
      if (storage.find(id) !== site) continue;
      const url = new URL(c.req.url);
      if (!trailingSlash && !segments.length) return c.redirect(`${pathname}/${url.search}`, 308);
      const file = await storage.openFile(site, path, trailingSlash);
      if (file === 'changed') continue;
      if (file === 'redirect') return c.redirect(`${pathname}/${url.search}`, 308);
      if (!file) return c.notFound();
      c.header('X-GlowShare-Revision', site.revision);
      if (probing) {
        await file.handle.close();
        if (storage.find(id) !== site) continue;
        return c.body(null, 204);
      }
      let html: Buffer<ArrayBuffer> | undefined;
      if (lookup(file.name) === 'text/html' && file.bytes <= maxHashedHtmlBytes) {
        try { html = await file.handle.readFile(); }
        finally { await file.handle.close(); }
        if (storage.find(id) !== site) continue;
      }
      const { security } = site;
      const header = security.mode === 'enforce' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only';
      c.header(header, contentPolicy(security, html));
      if (security.crossOriginIsolation) {
        c.header('Cross-Origin-Opener-Policy', 'same-origin');
        c.header('Cross-Origin-Embedder-Policy', 'require-corp');
      }
      if (c.req.method === 'HEAD') {
        if (!html) await file.handle.close();
        return fileResponse(c, file.name, file.bytes, null);
      }
      if (html) return fileResponse(c, file.name, html.length, html);
      return fileResponse(c, file.name, file.bytes, Readable.toWeb(file.handle.createReadStream()) as ReadableStream);
    }
    return c.text('The site is being updated. Please retry.', 503);
  }

  app.get('/health', c => c.text('OK'));
  const limitLogin = createMiddleware<AppEnv>(async (c, next) => {
    loginRate(c.get('rateClient'));
    await next();
  });
  app.post('/api/login', limitLogin, smallBody, async c => {
    const form = loginSchema.safeParse(parseJson(await c.req.text()));
    if (!form.success || !await verifyAdmin(form.data.username, form.data.password)) {
      return c.json({ error: 'That username or password is incorrect.' }, 401);
    }
    sessions.revoke(getCookie(c, cookie));
    const { token, maxAge } = sessions.create(form.data.username);
    setCookie(c, cookie, token, { ...cookieOptions, maxAge });
    return c.json({ ok: true });
  });

  const verifyPublisher = createAuthenticator(auth.publishers);
  const publisherAuthRate = createRateLimit(rateLimits.basicAuth);
  if (deployments) {
    app.use('/api/v1/*', async (c, next) => {
      const bearer = /^Bearer (gs_[\w-]{43})$/i.exec(c.req.header('authorization') ?? '');
      if (bearer) {
        const token = deployments.tokens.authenticate(bearer[1]);
        if (!token || !Object.hasOwn(auth.publishers, token.publisher)) {
          publisherAuthRate(c.get('rateClient'));
          return c.json({ error: 'Invalid deployment token.' }, 401);
        }
        c.set('publisher', token.publisher);
        c.set('tokenId', token.id);
        return next();
      }
      const credentials = basicCredentials(c.req.header('authorization'));
      if (!credentials || !await verifyPublisher(credentials.name, credentials.password, () => publisherAuthRate(c.get('rateClient')))) {
        return c.json({ error: 'Publisher authentication required.' }, 401);
      }
      c.set('publisher', credentials.name);
      await next();
    });
    app.get('/api/v1/publisher', c => c.json({ name: c.get('publisher') }));
    app.get('/api/v1/sites', c => c.json({ sites: storage.list()
      .filter(site => deployments.allowed(storage.find(site.id), c.get('publisher'), c.get('tokenId')))
      .map(({ id, expiresAt }) => ({ id, expiresAt })) }));
    const destination = (id: string, publisher: string, tokenId?: string) => {
      const site = storage.find(id);
      if (!site || !deployments.allowed(site, publisher, tokenId)) throw new PublishError('Publishing access denied.', 403);
      return site;
    };
    app.post('/api/v1/sites/:site/deployments', limitUploads, formLimit, async c => {
      const publisher = c.get('publisher');
      const site = destination(c.req.param('site'), publisher, c.get('tokenId'));
      const form = await c.req.raw.formData().catch(() => { throw new PublishError('Expected a multipart archive.'); });
      const archive = form.get('archive');
      if (!(archive instanceof File) || [...form.keys()].length !== 1 || !/\.zip$/i.test(archive.name)) {
        throw new PublishError('Provide one archive ZIP.');
      }
      return c.json(await deployments.accept(site, publisher, archive, c.get('tokenId')), 202);
    });
    app.get('/api/v1/sites/:site/deployments/:id', c => {
      const publisher = c.get('publisher');
      const site = destination(c.req.param('site'), publisher, c.get('tokenId'));
      return c.json(deployments.status(site, c.req.param('id'), publisher, config.siteOrigin.origin));
    });
    app.all('/api/v1/*', c => c.notFound());
  }

  app.use('/api/*', async (c, next) => {
    const admin = sessions.name(getCookie(c, cookie));
    if (!admin) return c.json({ error: 'Sign in to manage sites.' }, 401);
    c.set('admin', admin);
    await next();
  });

  if (deployments) {
    const siteForTokens = (id: string) => {
      const site = storage.find(id);
      if (!site) throw new PublishError('Site unavailable.', 404);
      return site;
    };
    app.get('/api/sites/:id/tokens', c => c.json(deployments.tokens.list(siteForTokens(c.req.param('id')))));
    app.post('/api/sites/:id/tokens', smallBody, async c => {
      const input = tokenInput.safeParse(parseJson(await c.req.text()));
      const site = siteForTokens(c.req.param('id'));
      if (!input.success || !deployments.allowed(site, input.data.publisher)) {
        throw new PublishError('Choose a name and a publisher with access to this site.');
      }
      return c.json(deployments.tokens.create(site, input.data), 201);
    });
    app.delete('/api/sites/:id/tokens/:token', c => {
      deployments.tokens.revoke(siteForTokens(c.req.param('id')), c.req.param('token'));
      return c.body(null, 204);
    });
  }

  app.post('/api/logout', c => {
    sessions.revoke(getCookie(c, cookie));
    setCookie(c, cookie, '', { ...cookieOptions, maxAge: 0 });
    return c.json({ ok: true });
  });
  app.get('/api/dashboard', c => c.json({
    admin: c.get('admin'), siteOrigin: config.siteOrigin.origin, mcpEnabled: config.mcpEnabled, publishingEnabled: config.publishingEnabled,
    viewers: Object.keys(auth.viewers),
    defaultViewers: auth.defaultViewers, publishers: config.mcpEnabled || deployments ? Object.keys(auth.publishers) : [], sites: storage.list(),
  }));
  app.post('/api/sites', limitUploads, formLimit, async c => {
    const { form, uploads } = await uploadForm(c);
    const id = publishSlugSchema.safeParse(form.get('slug') ?? '');
    if (!id.success) throw new PublishError(id.error.issues[0].message);
    const securityField = form.get('security');
    const security = securityField === null ? defaultSiteSecurity : parseSiteSecurity(parseJson(securityField));
    const settingsField = form.get('settings');
    const access = settings(settingsField === null ? null : parseJson(settingsField));
    const site = await storage.publish({ id: id.data, settings: { ...access, security }, mode: 'replace', uploads });
    return c.json(site, 201);
  });
  app.patch('/api/sites/:id', smallBody, async c => c.json(await storage.changeSettings(c.req.param('id'), settings(parseJson(await c.req.text())))));
  app.patch('/api/sites/:id/availability', smallBody, async c => {
    const change = z.strictObject({ enabled: z.boolean() }).safeParse(parseJson(await c.req.text()));
    if (!change.success) throw new PublishError('Choose whether this site is enabled.');
    return c.json(await storage.changeSettings(c.req.param('id'), change.data));
  });
  app.post('/api/sites/:id/accounts', smallBody, async c => {
    const site = storage.find(c.req.param('id'));
    if (!site) throw new PublishError('This site is no longer available.', 404);
    const input = siteAccountSchema.safeParse(parseJson(await c.req.text()));
    if (!input.success) {
      throw new PublishError(input.error.issues[0].path[0] === 'username'
        ? 'Start with a letter or digit. Use up to 64 letters, digits, dots, underscores or hyphens.'
        : 'Use a nonblank password of at least 12 characters and at most 72 UTF-8 bytes.');
    }
    const { username, password } = input.data;
    if (Object.hasOwn(auth.viewers, username)) throw new PublishError('That username belongs to a workspace viewer.', 409);
    return c.json(await storage.changeAccount(site, username, await hash(password, 12)), 201);
  });
  app.delete('/api/sites/:id/accounts/:username', async c => {
    const site = storage.find(c.req.param('id'));
    if (!site) throw new PublishError('This site is no longer available.', 404);
    return c.json(await storage.changeAccount(site, c.req.param('username'), null));
  });
  app.patch('/api/sites/:id/security', smallBody, async c => {
    const security = parseSiteSecurity(parseJson(await c.req.text()));
    return c.json(await storage.changeSettings(c.req.param('id'), { security }));
  });
  app.post('/api/sites/:id/files', limitUploads, formLimit, async c => {
    const { form, uploads } = await uploadForm(c);
    const mode = updateModeSchema.safeParse(form.get('mode'));
    if (!mode.success) throw new PublishError('Choose how to update the site.');
    return c.json(await storage.publish({ id: c.req.param('id'), mode: mode.data, uploads }));
  });
  app.delete('/api/sites/:id', async c => {
    await storage.delete(c.req.param('id'));
    return c.body(null, 204);
  });

  if (config.mcpEnabled) {
    app.use('/mcp', async (c, next) => {
      if (c.req.header('origin') && c.req.header('origin') !== config.adminOrigin.origin) return c.text('Origin rejected.', 403);
      const credentials = basicCredentials(c.req.header('authorization'));
      if (!credentials || !await verifyPublisher(credentials.name, credentials.password, () => publisherAuthRate(c.get('rateClient')))) {
        c.header('WWW-Authenticate', 'Basic realm="GlowShare MCP", charset="UTF-8"');
        return c.text('Use a publisher account to connect.', 401);
      }
      c.set('publisher', credentials.name);
      await next();
    });
    app.post('/mcp', limitUploads, c => handleMcp(c.req.raw, c.get('publisher'), storage));
    app.all('/mcp', c => handleMcp(c.req.raw, c.get('publisher'), storage));
  }

  app.get('/', c => c.redirect('/dashboard', 302));
  app.on('GET', ['/dashboard', '/dashboard/publish', '/dashboard/sites'], async c => {
    const page = await readFile(dashboardPath);
    return fileResponse(c, 'index.html', page.length, page);
  });
  app.get('/assets/:name', async c => {
    const name = c.req.param('name');
    if (!assetNameSchema.safeParse(name).success) return c.notFound();
    const file = await readFile(resolve('dist/assets', name)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    return file ? fileResponse(c, name, file.length, file) : c.notFound();
  });
  return app;
}
