import { randomBytes } from 'node:crypto';
import { hash } from 'bcryptjs';
import { createAuthFile, type AuthConfig } from './auth.ts';
import { readConfig } from './config.ts';

const password = () => randomBytes(24).toString('base64url');
const { authFile, mcpEnabled, publishingEnabled } = readConfig();
const admin = password();
const viewer = password();
const publisher = mcpEnabled || publishingEnabled ? password() : undefined;

try {
  const config: AuthConfig = {
    admins: { admin: await hash(admin, 12) },
    viewers: { viewer: await hash(viewer, 12) },
    defaultViewers: ['viewer'],
    publishers: publisher ? { publisher: await hash(publisher, 12) } : {},
  };
  await createAuthFile(authFile, config);
  console.log(`Created ${authFile}. Save these passwords now; the file contains only hashes.`);
  console.log(`Admin      admin       ${admin}\nViewer     viewer      ${viewer}`);
  if (publisher) console.log(`Publisher  publisher   ${publisher}`);
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  console.error(`Auth configuration already exists at ${authFile}.`);
  process.exitCode = 1;
}
