import { resolve } from 'node:path';

export const defaultPort = 4521;

function origin(value: string | undefined, fallback: string, name: string) {
  const url = new URL(value ?? fallback);
  if (!['http:', 'https:'].includes(url.protocol) || url.href !== `${url.origin}/`) {
    throw new Error(`${name} must be an HTTP(S) origin without a path.`);
  }
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw new Error(`${name} must use HTTPS outside loopback.`);
  }
  return url;
}

export function readConfig(env = process.env) {
  const port = Number(env.QP_PORT ?? defaultPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('QP_PORT must be a valid TCP port.');
  const bind = env.QP_BIND ?? '127.0.0.1';
  if (bind !== '127.0.0.1' && !env.QP_ADMIN_ORIGIN) {
    throw new Error('Set QP_ADMIN_ORIGIN when binding outside loopback.');
  }
  const adminOrigin = origin(env.QP_ADMIN_ORIGIN, `http://localhost:${port}`, 'QP_ADMIN_ORIGIN');
  const siteOrigin = origin(env.QP_SITE_ORIGIN, adminOrigin.origin, 'QP_SITE_ORIGIN');
  const trustProxy = env.QP_TRUST_PROXY ?? 'false';
  if (trustProxy !== 'true' && trustProxy !== 'false') throw new Error('QP_TRUST_PROXY must be true or false.');
  const mcpDisabled = env.QP_MCP_DISABLED ?? 'false';
  if (mcpDisabled !== 'true' && mcpDisabled !== 'false') throw new Error('QP_MCP_DISABLED must be true or false.');
  return {
    port, bind, adminOrigin, siteOrigin, trustProxy: trustProxy === 'true', mcpEnabled: mcpDisabled === 'false',
    dataDir: resolve(env.QP_DATA_DIR ?? '.local/sites'),
    authFile: resolve(env.QP_AUTH_FILE ?? '.local/auth.json'),
    bootstrapAdmin: {
      username: env.QP_BOOTSTRAP_ADMIN_USERNAME,
      passwordHash: env.QP_BOOTSTRAP_ADMIN_PASSWORD_HASH,
    },
    cleanupIntervalMs: 5000,
  };
}
