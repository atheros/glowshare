import { resolve } from 'node:path';
import { z } from 'zod';

export const defaultPort = 4521;

const origin = z.string().transform((value, ctx) => {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.href !== `${url.origin}/`) {
    ctx.addIssue({ code: 'custom', message: 'Must be an HTTP(S) origin without a path.' });
    return z.NEVER;
  }
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) {
    ctx.addIssue({ code: 'custom', message: 'Must use HTTPS outside loopback.' });
    return z.NEVER;
  }
  return url;
});

const portError = 'Must be a valid TCP port.';
const flag = z.stringbool({ truthy: ['true'], falsy: ['false'], case: 'sensitive', error: 'Must be true or false.' });
const path = z.string().refine(value => value.trim().length > 0 && !value.includes('\0'), 'Must be a non-empty path.');

const environmentSchema = z.object({
  PORT: z.string().transform(Number).pipe(z.int(portError).min(1, portError).max(65_535, portError)).default(defaultPort),
  HOST: z.string().regex(/^[^\s\0]+$/, 'Must be a non-empty bind address without whitespace.').default('127.0.0.1'),
  GS_ADMIN_ORIGIN: origin.optional(),
  GS_SITE_ORIGIN: origin.optional(),
  GS_TRUST_PROXY: flag.default(false),
  GS_PUBLISHING_API: flag.default(false),
  GS_MCP_DISABLED: flag.default(false),
  GS_DATA_DIR: path.default('.local/sites'),
  GS_AUTH_FILE: path.default('.local/auth.json'),
  GS_BOOTSTRAP_ADMIN_USERNAME: z.string().optional(),
  GS_BOOTSTRAP_ADMIN_PASSWORD_HASH: z.string().optional(),
}).refine(env => env.HOST === '127.0.0.1' || env.GS_ADMIN_ORIGIN !== undefined, {
  path: ['GS_ADMIN_ORIGIN'],
  message: 'Set this when binding outside loopback.',
});

export function readConfig(env = process.env) {
  const parsed = environmentSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid GlowShare environment:\n${issues.join('\n')}`);
  }

  const settings = parsed.data;
  const adminOrigin = settings.GS_ADMIN_ORIGIN ?? new URL(`http://localhost:${settings.PORT}`);
  return {
    port: settings.PORT,
    bind: settings.HOST,
    adminOrigin,
    siteOrigin: settings.GS_SITE_ORIGIN ?? new URL(adminOrigin.origin),
    trustProxy: settings.GS_TRUST_PROXY,
    publishingEnabled: settings.GS_PUBLISHING_API,
    mcpEnabled: !settings.GS_MCP_DISABLED,
    dataDir: resolve(settings.GS_DATA_DIR),
    authFile: resolve(settings.GS_AUTH_FILE),
    bootstrapAdmin: {
      username: settings.GS_BOOTSTRAP_ADMIN_USERNAME,
      passwordHash: settings.GS_BOOTSTRAP_ADMIN_PASSWORD_HASH,
    },
    cleanupIntervalMs: 5000,
  };
}
