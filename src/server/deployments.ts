import { randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Tokens } from './tokens.ts';
import { uploadLimit } from '../shared/contracts.ts';
import { PublishError } from './files.ts';
import type { Storage, StoredSite } from './storage.ts';

interface Job {
  id: string;
  site: string;
  instance: string;
  base: string;
  publisher: string;
  sequence: number;
  tokenId?: string;
  bytes: number;
  state: 'queued' | 'publishing' | 'published' | 'failed' | 'superseded';
  revision?: string;
  finished?: number;
}

const retention = 7 * 86400_000;
const pending = (job: Job) => job.state === 'queued' || job.state === 'publishing';

export class Deployments {
  readonly tokens: Tokens;
  private readonly directory: string;
  private readonly storage: Storage;
  private readonly publishers: Record<string, string>;
  private readonly jobs = new Map<string, Job>();
  private readonly proofs = new Map<string, { site: StoredSite; expires: number }>();
  private running = false;
  private sequence = 0;

  constructor(root: string, storage: Storage, publishers: Record<string, string>) {
    this.tokens = new Tokens(root);
    this.directory = join(root, 'deployments');
    this.storage = storage;
    this.publishers = publishers;
  }

  private path(id: string, extension: string) {
    return join(this.directory, `${id}.${extension}`);
  }

  async initialize() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const files = await readdir(this.directory);
    for (const file of files.filter(name => /^dep_[a-f0-9-]+\.json$/.test(name))) {
      const job: Job = JSON.parse(await readFile(join(this.directory, file), 'utf8'));
      if (`${job.id}.json` !== file) throw new Error('Invalid deployment record.');
      this.sequence = Math.max(this.sequence, job.sequence);
      this.jobs.set(job.id, job);
    }
    for (const file of files) {
      const match = /^(dep_[a-f0-9-]+)\.(tmp|zip)$/.exec(file);
      if (!match) continue;
      const job = this.jobs.get(match[1]);
      if (match[2] === 'tmp' || !job || !pending(job)) await rm(join(this.directory, file));
    }
    await this.cleanup();
    this.schedule();
  }

  async cleanup() {
    for (const [id, job] of this.jobs) {
      if (job.finished && job.finished < Date.now() - retention) {
        await rm(this.path(id, 'json'), { force: true });
        this.jobs.delete(id);
      }
    }
    for (const [key, proof] of this.proofs) if (proof.expires <= Date.now()) this.proofs.delete(key);
  }

  private async save(job: Job) {
    await writeFile(this.path(job.id, 'tmp'), JSON.stringify(job), { flush: true, mode: 0o600 });
    await rename(this.path(job.id, 'tmp'), this.path(job.id, 'json'));
    this.jobs.set(job.id, job);
  }

  allowed(site: StoredSite | undefined, publisher: string, tokenId?: string) {
    return !!site?.enabled && Object.hasOwn(this.publishers, publisher) && site.publishers.includes(publisher) &&
      (!tokenId || this.tokens.allows(tokenId, site, publisher));
  }

  async accept(site: StoredSite, publisher: string, archive: File, tokenId?: string) {
    if (!archive.size || archive.size > uploadLimit) throw new PublishError('Upload a non-empty ZIP up to 128 MiB.', 413);
    const queue = [...this.jobs.values()].filter(pending);
    if (queue.length >= 16 || queue.reduce((total, job) => total + job.bytes, archive.size) > 4 * uploadLimit) {
      throw new PublishError('Deployment queue is full. Try again later.', 409);
    }
    const id = `dep_${randomUUID()}`;
    try {
      await writeFile(this.path(id, 'zip'), archive.stream(), { flush: true, mode: 0o600 });
      if (this.storage.find(site.id) !== site || !this.allowed(site, publisher, tokenId)) throw new PublishError('Site changed.', 409);
      await this.save({
        id, site: site.id, publisher, tokenId, state: 'queued', sequence: ++this.sequence, bytes: archive.size,
        instance: site.instance ?? site.revision, base: site.manualRevision ?? site.revision,
      });
    } catch (error) {
      await rm(this.path(id, 'zip'), { force: true });
      throw error;
    }
    this.schedule();
    return { id, state: 'queued', statusPath: `/api/v1/sites/${site.id}/deployments/${id}` };
  }

  private schedule() {
    if (this.running) return;
    this.running = true;
    setImmediate(() => {
      void this.drain().catch(() => {
        console.error('Deployment storage unavailable. Retrying.');
        setTimeout(() => this.schedule(), 5000).unref();
      }).finally(() => { this.running = false; });
    });
  }

  private async drain() {
    for (;;) {
      const job = [...this.jobs.values()].filter(pending).sort((a, b) => a.sequence - b.sequence)[0];
      if (!job) return;
      await this.save({ ...job, state: 'publishing' });
      const site = this.storage.find(job.site);
      const authorize = (current: StoredSite) => {
        if (!this.allowed(current, job.publisher, job.tokenId) || (current.instance ?? current.revision) !== job.instance) {
          throw new PublishError('Publisher access lost.', 403);
        }
        if ((current.manualRevision ?? current.revision) !== job.base) throw new PublishError('Superseded.', 409);
      };
      try {
        if (site?.deploymentId === job.id) {
          job.revision = site.revision;
        } else {
          const published = await this.storage.publish({
            id: job.site, publisher: job.publisher, mode: 'replace', deployment: { id: job.id, authorize },
            uploads: [{ name: 'site.zip', bytes: job.bytes, open: async () => createReadStream(this.path(job.id, 'zip')) }],
          });
          job.revision = published.revision;
        }
        job.state = 'published';
      } catch (error) {
        job.state = error instanceof PublishError && error.message === 'Superseded.' ? 'superseded' : 'failed';
      }
      await this.save({ ...job, finished: Date.now() });
      await rm(this.path(job.id, 'zip'), { force: true });
    }
  }

  status(site: StoredSite, id: string, publisher: string, origin: string) {
    const job = this.jobs.get(id);
    if (!job || job.site !== site.id || job.publisher !== publisher || job.instance !== (site.instance ?? site.revision)) {
      throw new PublishError('Deployment not found.', 404);
    }
    if (job.state === 'failed') return { id, state: job.state, error: 'Could not publish. Check the ZIP and site permissions.' };
    if (job.state !== 'published') return { id, state: job.state };
    if (job.revision !== site.revision) return { id, state: 'superseded' };
    let proof: string | undefined;
    if (site.viewers !== 'public') {
      proof = randomBytes(32).toString('base64url');
      if (this.proofs.size >= 4096) this.proofs.delete(this.proofs.keys().next().value!);
      this.proofs.set(proof, { site, expires: Date.now() + 30_000 });
    }
    return { id, state: job.state, revision: job.revision, url: `${origin}/s/${site.id}/`, proof };
  }

  verify(site: StoredSite, key: string) {
    const proof = this.proofs.get(key);
    return proof?.site === site && proof.expires > Date.now();
  }
}
