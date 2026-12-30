import { createHash, randomBytes } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { compare } from 'bcryptjs';
import { z } from 'zod';

export const accountName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/);
const hash = z.string().regex(/^\$2[aby]\$(?:0[4-9]|1[0-4])\$[./A-Za-z0-9]{53}$/);
const bootstrapAdminSchema = z.object({ username: accountName, passwordHash: hash });
export const accounts = z.record(accountName, hash);
const authSchema = z.strictObject({
  admins: accounts,
  viewers: accounts,
  defaultViewers: z.array(accountName),
  publishers: accounts,
}).refine(auth => Object.keys(auth.admins).length > 0 &&
  auth.defaultViewers.every(viewer => Object.hasOwn(auth.viewers, viewer)),
{ message: 'Configure at least one admin and only use configured viewers as defaults.' });

export type AuthConfig = z.infer<typeof authSchema>;

export async function createAuthFile(path: string, config: AuthConfig) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const temporaryDirectory = await mkdtemp(join(directory, '.auth-'));
  const temporaryFile = join(temporaryDirectory, 'auth.json');
  try {
    await writeFile(temporaryFile, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flush: true });
    // Publish the complete file atomically without replacing an existing account file.
    await link(temporaryFile, path);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function loadAuth(path: string, bootstrapAdmin?: { username?: string; passwordHash?: string }): Promise<AuthConfig> {
  const raw = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (raw !== undefined) return authSchema.parse(JSON.parse(raw));

  if (bootstrapAdmin?.username === undefined && bootstrapAdmin?.passwordHash === undefined) {
    throw new Error(`Auth configuration missing at ${path}. Run node --env-file-if-exists=.env src/server/setup.ts or configure admin bootstrap.`);
  }
  const parsed = bootstrapAdminSchema.safeParse(bootstrapAdmin);
  if (!parsed.success) {
    throw new Error('Set GS_BOOTSTRAP_ADMIN_USERNAME to a valid account name and GS_BOOTSTRAP_ADMIN_PASSWORD_HASH to a bcrypt hash with cost 04–14.');
  }

  const { username, passwordHash } = parsed.data;
  const config: AuthConfig = { admins: { [username]: passwordHash }, viewers: {}, defaultViewers: [], publishers: {} };
  try {
    await createAuthFile(path, config);
    return config;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return authSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  }
}

export function basicCredentials(header: string | undefined) {
  const value = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header ?? '')?.[1];
  if (!value || value.length > 256) return null;
  const credentials = Buffer.from(value, 'base64').toString('utf8');
  const split = credentials.indexOf(':');
  return split > 0 ? { name: credentials.slice(0, split), password: credentials.slice(split + 1) } : null;
}

const dummyHash = '$2b$12$ySJ3QXb0nOG81BrsqjZkoemH8H7x5FZjGgxQHDobfzvTsvzDNlA7S';
const maxPendingComparisons = 2;

export class AuthenticationBusyError extends Error {}

export function createAuthenticator(accounts: Record<string, string>) {
  const verify = createPasswordVerifier();
  return (username: string, password: string, beforeCompare?: () => void) =>
    verify(Object.hasOwn(accounts, username) ? accounts[username] : undefined, password, beforeCompare);
}

export function createPasswordVerifier() {
  const validCredentials = new Map<string, number>();
  const pending = new Map<string, Promise<boolean>>();

  return async (hash: string | undefined, password: string, beforeCompare?: () => void) => {
    if (Buffer.byteLength(password) > 72) return false;
    const key = createHash('sha256').update(JSON.stringify([hash, password])).digest('base64url');
    if (hash && (validCredentials.get(key) ?? 0) > Date.now()) return true;
    const comparison = pending.get(key);
    if (comparison) return comparison;
    if (pending.size >= maxPendingComparisons) throw new AuthenticationBusyError();
    beforeCompare?.();

    const check = compare(password, hash ?? dummyHash).then(matches => {
      if (!matches || !hash) return false;
      if (validCredentials.size >= 256) validCredentials.clear();
      validCredentials.set(key, Date.now() + 60_000);
      return true;
    });
    pending.set(key, check);
    try { return await check; }
    finally { pending.delete(key); }
  };
}

const sessionLifetime = 8 * 60 * 60;

export class Sessions {
  private sessions = new Map<string, { name: string; expires: number }>();

  create(name: string) {
    const now = Date.now();
    for (const [token, session] of this.sessions) if (session.expires <= now) this.sessions.delete(token);
    const token = randomBytes(32).toString('base64url');
    this.sessions.set(token, { name, expires: now + sessionLifetime * 1000 });
    return { token, maxAge: sessionLifetime };
  }

  name(token: string | undefined) {
    const session = token ? this.sessions.get(token) : undefined;
    return session && session.expires > Date.now() ? session.name : undefined;
  }

  revoke(token: string | undefined) {
    if (token) this.sessions.delete(token);
  }
}
