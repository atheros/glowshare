#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { input, password, select } from '@inquirer/prompts';
import { contents, pack } from './archive.ts';
import { check, request, result, submit } from './client.ts';
import { destination, origin, parseConfig } from './config.ts';

async function credentials(host: string) {
  const { AsyncEntry } = await import('@napi-rs/keyring');
  return new AsyncEntry('GlowShare CLI', host);
}

async function authorization(host: string) {
  const token = process.env.GLOWSHARE_TOKEN;
  if (token !== undefined) {
    const trusted = process.env.GLOWSHARE_ORIGIN;
    if (!trusted || origin(trusted, 'GLOWSHARE_ORIGIN') !== host) throw new Error('Target does not match GLOWSHARE_ORIGIN.');
    if (!/^gs_[\w-]{43}$/.test(token)) throw new Error('Invalid GLOWSHARE_TOKEN.');
    return `Bearer ${token}`;
  }
  const saved = await (await credentials(host)).getPassword();
  if (!saved) throw new Error('Run glowshare login with the admin origin first.');
  return saved;
}

async function initialize(hostArg?: string, siteArg?: string, targetArg?: string, sourceArg?: string) {
  const interactive = process.stdin.isTTY && !json;
  if (!interactive && (!hostArg || !siteArg)) throw new Error('Provide an admin origin and --site for noninteractive init.');
  const host = origin(hostArg ?? await input({ message: 'Admin origin', required: true }));
  const { sites } = await result(await request(host, 'sites', await authorization(host)));
  const choices = sites.map(({ id }: { id: string }) => ({ value: id }));
  if (!choices.length) throw new Error('No sites available. Grant this publisher access first.');
  const site = siteArg ?? await select<string>({ message: 'Site to update', choices });
  if (!choices.some(({ value }: { value: string }) => value === site)) throw new Error('Site unavailable for this publisher.');
  const name = targetArg ?? (interactive ? await input({ message: 'Target name', default: 'demo' }) : 'demo');
  const source = sourceArg ?? (interactive ? await input({ message: 'Build directory or ZIP', default: 'dist' }) : 'dist');
  const config = parseConfig({
    $schema: './node_modules/@glowshare/cli/schema.json', defaultTarget: name, source, targets: { [name]: { host, site } },
  });
  await writeFile('.glowshare.json', JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
  output(config, 'Created .glowshare.json');
}

let json = false;
function output(data: unknown, plain?: string) {
  if (json) console.log(JSON.stringify(data));
  else if (plain) console.log(plain);
}

async function main() {
  const { values, positionals: [command, argument, ...extra] } = parseArgs({
    allowPositionals: true, options: {
      target: { type: 'string' }, timeout: { type: 'string' }, wait: { type: 'boolean' }, 'no-wait': { type: 'boolean' },
      json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, site: { type: 'string' }, source: { type: 'string' },
    },
  });
  json = !!values.json;
  const commands = ['init', 'login', 'logout', 'whoami', 'sites', 'deploy', 'status'];
  if (!commands.includes(command) || extra.length) throw new Error(`Usage: glowshare ${commands.join('|')}`);
  const deploying = command === 'deploy';
  const checking = command === 'status';
  const dryRun = values['dry-run'];
  const allowed = command === 'init' ? ['site', 'source', 'target']
    : deploying ? ['target', 'timeout', 'wait', 'no-wait', 'dry-run'] : checking ? ['target', 'timeout', 'wait'] : [];
  if (Object.keys(values).some(key => key !== 'json' && !allowed.includes(key)) ||
      (values.wait && values['no-wait']) || (checking && !argument) ||
      (dryRun && (values.wait || values['no-wait'] || values.timeout !== undefined))) {
    throw new Error('Check command arguments and wait flags.');
  }
  if (command === 'init') return initialize(argument, values.site, values.target, values.source);
  const timeout = Number(values.timeout ?? 120);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 86400) throw new Error('Timeout must be 1–86400 seconds.');
  if (deploying || checking) {
    const target = await destination(process.cwd(), values.target, deploying ? argument : undefined);
    console.error(`Target ${target.name}`);
    const archive = deploying ? await pack(target.path) : undefined;
    if (archive && dryRun) {
      const files = await contents(archive);
      return output({ target: target.name, host: target.host, site: target.site, source: target.path, bytes: archive.length, files },
        [`Would replace ${target.site} on ${target.host} (${target.name})`, `${target.path} · ${archive.length} bytes packed`,
          ...files.map(file => `${JSON.stringify(file.path)} · ${file.bytes} bytes`)].join('\n'));
    }
    const auth = await authorization(target.host);
    const id = archive ? await submit(target, auth, archive) : argument!;
    console.error(`Deployment ${id}`);
    if (values['no-wait']) return output({ id }, id);
    const status = await check(target, auth, id, deploying || !!values.wait, timeout);
    return output(status, status.url ?? status.state);
  }

  const host = argument ? origin(argument) : (await destination(process.cwd())).host;
  if (command === 'logout') {
    await (await credentials(host)).deleteCredential();
    return output({ ok: true });
  }
  if (command === 'login') {
    if (process.env.GLOWSHARE_TOKEN !== undefined) {
      await result(await request(host, 'publisher', await authorization(host)));
      return output({ ok: true });
    }
    if (json || !process.stdin.isTTY) throw new Error('Interactive login requires a terminal without --json.');
    const name = await input({ message: 'Publisher name', required: true });
    const secret = await password({ message: 'Publisher password' });
    const auth = `Basic ${Buffer.from(`${name}:${secret}`).toString('base64')}`;
    await result(await request(host, 'publisher', auth));
    await (await credentials(host)).setPassword(auth);
    return;
  }
  const list = command === 'sites';
  const data = await result(await request(host, list ? 'sites' : 'publisher', await authorization(host)));
  if (list) {
    const sites = data.sites.map(({ id, expiresAt }: { id: string; expiresAt: string | null }) => ({ id, expiresAt }));
    return output({ sites }, sites.map(({ id }: { id: string }) => id).join('\n'));
  }
  output({ name: data.name }, data.name);
}

main().catch(error => {
  const message = error.code?.startsWith('ERR_PARSE_ARGS') ? 'Invalid command arguments.' : error.message;
  if (json) output({ error: message });
  else console.error(message);
  process.exitCode = 1;
});
