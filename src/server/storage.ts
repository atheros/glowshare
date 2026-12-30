import { randomInt, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { cp, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { defaultSiteSecurity, siteSecuritySchema, siteSettingsSchema, siteSlugSchema, type Site, type SiteSecurity, type SiteSettings, type UpdateMode } from '../shared/contracts.ts';
import { inventory, PublishError, siteFileSchema, withFiles, type Upload } from './files.ts';
import { accounts } from './auth.ts';
import { legacySiteSecurity } from './security.ts';

const storedSiteSchema = z.object({
  ...siteSettingsSchema.shape,
  enabled: z.boolean().default(true),
  viewerHashes: accounts.default({}),
  id: siteSlugSchema,
  instance: z.uuid().optional(),
  manualRevision: z.uuid().optional(),
  deploymentId: z.string().optional(),
  revision: z.uuid(),
  entry: siteFileSchema.shape.path,
  files: z.array(siteFileSchema),
  bytes: z.int().nonnegative(),
  updatedAt: z.iso.datetime(),
  security: siteSecuritySchema.partial().nullish()
    .transform(security => security ? { ...defaultSiteSecurity, ...security } : legacySiteSecurity),
});
const siteIndexSchema = z.array(storedSiteSchema);
export type StoredSite = z.infer<typeof storedSiteSchema>;
type SiteChanges = SiteSettings | { security: SiteSecurity } | { enabled: boolean };

const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
function generateId() {
  return Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

function isLive(site: StoredSite) {
  return !site.expiresAt || Date.parse(site.expiresAt) > Date.now();
}

export class Storage {
  private sites = new Map<string, StoredSite>();
  private queue = Promise.resolve();
  private readonly revisions: string;
  private readonly index: string;
  private readonly siteOrigin: string;

  constructor(root: string, siteOrigin: string) {
    this.revisions = join(root, 'revisions');
    this.index = join(root, 'sites.json');
    this.siteOrigin = siteOrigin;
  }

  async initialize() {
    await mkdir(this.revisions, { recursive: true });
    try {
      const stored = siteIndexSchema.parse(JSON.parse(await readFile(this.index, 'utf8')));
      this.sites = new Map(stored.map(site => [site.id, site]));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await this.cleanExpired();
  }

  private run<T>(operation: () => Promise<T>) {
    const result = this.queue.then(operation);
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  private async commit(next: Map<string, StoredSite>) {
    const temporary = `${this.index}.tmp`;
    await writeFile(temporary, JSON.stringify([...next.values()]), { flush: true, mode: 0o600 });
    await rename(temporary, this.index);
    this.sites = next;
  }

  private reclaim(revision: string) {
    return rm(join(this.revisions, revision), { recursive: true, force: true }).catch(error => {
      console.error('Could not reclaim site files. Cleanup will retry.', error);
    });
  }

  private describe({ id, enabled, updatedAt, bytes, files, viewers, viewerHashes, publishers, expiresAt, security }: StoredSite): Site {
    return { id, enabled, updatedAt, bytes, files: files.length, viewers, siteAccounts: Object.keys(viewerHashes),
      publishers, expiresAt, security, url: `${this.siteOrigin}/s/${id}/` };
  }

  list() {
    return [...this.sites.values()].filter(isLive).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(site => this.describe(site));
  }

  find(id: string) {
    const site = this.sites.get(id);
    return site && isLive(site) ? site : undefined;
  }

  publish(options: {
    id?: string; settings?: SiteSettings & { security: SiteSecurity }; mode: UpdateMode; uploads: Upload[]; publisher?: string;
    deployment?: { id: string; authorize: (site: StoredSite) => void };
  }) {
    return this.run(async () => {
      const { settings, mode, uploads, publisher } = options;
      let id = options.id;
      const old = id ? this.find(id) : undefined;
      if (settings) {
        if (old) throw new PublishError('That site URL is already taken.', 409);
        if (!id) do { id = generateId(); } while (this.sites.has(id));
      } else if (!old) {
        throw new PublishError('This site is no longer available.', 404);
      }
      if (publisher && (!old?.enabled || !old.publishers.includes(publisher))) throw new PublishError('You cannot publish to this site.', 403);

      if (old) options.deployment?.authorize(old);
      return withFiles(uploads, mode, async incoming => {
        const keep = old && mode !== 'replace' ? old : undefined;
        const { files, bytes } = inventory(keep?.files ?? [], incoming, mode);
        const entry = files.find(file => file.path === 'index.html')?.path ?? keep?.entry ??
          (files.length === 1 && !files[0].path.includes('/') ? files[0].path : undefined);
        if (!entry) throw new PublishError('Include an index.html at the site root, or upload a single file.');

        const revision = randomUUID();
        const destination = join(this.revisions, revision);
        const site: StoredSite = { ...(settings ?? old!), viewerHashes: old?.viewerHashes ?? {},
          enabled: old?.enabled ?? true,
          instance: old?.instance ?? old?.revision ?? revision,
          manualRevision: options.deployment ? old?.manualRevision ?? old?.revision : revision,
          deploymentId: options.deployment?.id,
          id: id!, revision, entry, files, bytes, updatedAt: new Date().toISOString() };
        const previousRevision = this.sites.get(site.id)?.revision;
        try {
          if (keep) await cp(join(this.revisions, keep.revision), destination, { recursive: true });
          else await mkdir(destination);
          for (const file of incoming) {
            const path = join(destination, file.path);
            await mkdir(dirname(path), { recursive: true });
            const stream = await file.open().catch(() => { throw new PublishError(`Could not read ${file.path}. Check the upload and try again.`); });
            await pipeline(stream, createWriteStream(path)).catch(error => {
              if (['EIO', 'ENOSPC', 'EACCES', 'EPERM'].includes(error.code)) throw error;
              throw new PublishError(`Could not extract ${file.path}. Check the upload and try again.`);
            });
          }
          if (!isLive(site)) throw new PublishError('The expiry time has already passed. Choose a future time.');
          if (old) options.deployment?.authorize(old);
          await this.commit(new Map(this.sites).set(site.id, site));
        } catch (error) {
          await this.reclaim(revision);
          throw error;
        }
        if (previousRevision) await this.reclaim(previousRevision);
        return { ...this.describe(site), revision };
      });
    });
  }

  changeSettings(id: string, settings: SiteChanges) {
    return this.update(id, () => settings);
  }

  changeAccount(expected: StoredSite, username: string, passwordHash: string | null) {
    return this.update(expected.id, site => {
      if (site !== expected) throw new PublishError('The site changed. Reload and try again.', 409);
      const viewerHashes = { ...site.viewerHashes };
      if (passwordHash === null) {
        if (!Object.hasOwn(viewerHashes, username)) throw new PublishError('That site account does not exist.', 404);
        delete viewerHashes[username];
      } else {
        if (Object.hasOwn(viewerHashes, username)) throw new PublishError('That username is already in use on this site.', 409);
        viewerHashes[username] = passwordHash;
      }
      return { viewerHashes };
    });
  }

  private update(id: string, changes: (site: StoredSite) => SiteChanges | { viewerHashes: Record<string, string> }) {
    return this.run(async () => {
      const old = this.find(id);
      if (!old) throw new PublishError('This site is no longer available.', 404);
      const site = { ...old, ...changes(old), updatedAt: new Date().toISOString() };
      if (!isLive(site)) throw new PublishError('The expiry time has already passed. Choose a future time.');
      await this.commit(new Map(this.sites).set(id, site));
      return this.describe(site);
    });
  }

  delete(id: string) {
    return this.run(async () => {
      const site = this.sites.get(id);
      if (!site) throw new PublishError('This site is no longer available.', 404);
      const next = new Map(this.sites);
      next.delete(id);
      await this.commit(next);
      await this.reclaim(site.revision);
    });
  }

  cleanExpired() {
    return this.run(async () => {
      const next = new Map([...this.sites].filter(([, site]) => isLive(site)));
      if (next.size !== this.sites.size) await this.commit(next);
      const retained = new Set([...next.values()].map(site => site.revision));
      for (const revision of await readdir(this.revisions)) {
        if (!retained.has(revision)) await this.reclaim(revision);
      }
    });
  }

  async openFile(site: StoredSite, path: string, trailingSlash: boolean) {
    if (this.find(site.id) !== site) return 'changed';
    const name = path ? `${path}${trailingSlash ? '/index.html' : ''}` : site.entry;
    const file = site.files.find(file => file.path === name);
    if (!file) {
      if (!trailingSlash && site.files.some(file => file.path === `${path}/index.html`)) return 'redirect';
      return null;
    }
    const handle = await open(join(this.revisions, site.revision, name), 'r').catch(error => {
      if (this.find(site.id) !== site) return null;
      throw error;
    });
    if (handle && this.find(site.id) === site) return { handle, name, bytes: file.bytes };
    await handle?.close();
    return 'changed';
  }
}
