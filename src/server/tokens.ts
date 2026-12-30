import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { accountName } from './auth.ts';
import { PublishError } from './files.ts';
import type { StoredSite } from './storage.ts';

export const tokenInput = z.strictObject({
  name: z.string().trim().min(1).max(64), publisher: accountName, expiresAt: z.iso.datetime().nullable(),
});
const record = tokenInput.extend({
  id: z.uuid(), instance: z.uuid(), verifier: z.string(), lastUsed: z.iso.datetime().nullable(),
});
type Token = z.infer<typeof record>;
const digest = (secret: string) => createHash('sha256').update(secret).digest('hex');
const instance = (site: StoredSite) => site.instance ?? site.revision;
const active = (token: Token) => !token.expiresAt || Date.parse(token.expiresAt) > Date.now();

export class Tokens {
  private readonly path: string;
  private records: Token[];

  constructor(directory: string) {
    this.path = join(directory, 'deployment-tokens.json');
    this.records = existsSync(this.path) ? z.array(record).parse(JSON.parse(readFileSync(this.path, 'utf8'))) : [];
  }

  private save(records: Token[]) {
    const temp = this.path + '.tmp';
    writeFileSync(temp, JSON.stringify(records), { mode: 0o600, flush: true });
    renameSync(temp, this.path);
    this.records = records;
  }

  list(site: StoredSite) {
    return this.records.filter(item => item.instance === instance(site))
      .map(({ id, name, publisher, expiresAt, lastUsed }) => ({ id, name, publisher, expiresAt, lastUsed }));
  }

  create(site: StoredSite, input: z.infer<typeof tokenInput>) {
    const secret = `gs_${randomBytes(32).toString('base64url')}`;
    const token = { ...input, instance: instance(site), id: randomUUID(), verifier: digest(secret), lastUsed: null };
    if (!active(token)) throw new PublishError('Choose a future expiry.');
    if (this.list(site).length >= 100) throw new PublishError('Revoke unused tokens before creating another.');
    this.save([...this.records, token]);
    return { secret, id: token.id };
  }

  revoke(site: StoredSite, id: string) {
    this.save(this.records.filter(token => token.id !== id || token.instance !== instance(site)));
  }

  authenticate(secret: string) {
    const verifier = digest(secret);
    const token = this.records.find(item => item.verifier === verifier);
    if (!token || !active(token)) return;
    if (!token.lastUsed || Date.now() - Date.parse(token.lastUsed) >= 60_000) {
      this.save(this.records.map(item => item === token ? { ...token, lastUsed: new Date().toISOString() } : item));
    }
    return { id: token.id, publisher: token.publisher };
  }

  allows(id: string, site: StoredSite, publisher: string) {
    return this.records.some(item => item.id === id && item.instance === instance(site) && item.publisher === publisher && active(item));
  }
}
