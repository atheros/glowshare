#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { input, password } from '@inquirer/prompts';
import { pack } from './archive.ts';
import { check, request, result, submit } from './client.ts';
import { destination, origin } from './config.ts';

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

async function main() {
  const { values, positionals: [command, argument, ...extra] } = parseArgs({
    allowPositionals: true, options: {
      target: { type: 'string' }, timeout: { type: 'string' }, wait: { type: 'boolean' }, 'no-wait': { type: 'boolean' },
    },
  });
  const commands = ['login', 'logout', 'whoami', 'sites', 'deploy', 'status'];
  if (!commands.includes(command) || extra.length) throw new Error(`Usage: glowshare ${commands.join('|')}`);
  const deploying = command === 'deploy';
  const checking = command === 'status';
  if ((values.wait && values['no-wait']) || (!deploying && values['no-wait']) ||
      (!checking && !deploying && Object.keys(values).length) || (checking && !argument)) {
    throw new Error('Check command arguments and wait flags.');
  }
  const timeout = Number(values.timeout ?? 120);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 86400) throw new Error('Timeout must be 1–86400 seconds.');
  if (deploying || checking) {
    const target = await destination(process.cwd(), values.target, deploying ? argument : undefined);
    console.error(`Target ${target.name}`);
    const archive = deploying ? await pack(target.path) : undefined;
    const auth = await authorization(target.host);
    const id = archive ? await submit(target, auth, archive) : argument!;
    console.error(`Deployment ${id}`);
    if (values['no-wait']) return console.log(id);
    const status = await check(target, auth, id, deploying || !!values.wait, timeout);
    return console.log(status.url ?? status.state);
  }

  const host = argument ? origin(argument) : (await destination(process.cwd())).host;
  if (command === 'logout') {
    await (await credentials(host)).deleteCredential();
    return;
  }
  if (command === 'login') {
    if (process.env.GLOWSHARE_TOKEN !== undefined) {
      await result(await request(host, 'publisher', await authorization(host)));
      return;
    }
    if (!process.stdin.isTTY) throw new Error('Interactive login requires a terminal.');
    const name = await input({ message: 'Publisher name', required: true });
    const secret = await password({ message: 'Publisher password' });
    const auth = `Basic ${Buffer.from(`${name}:${secret}`).toString('base64')}`;
    await result(await request(host, 'publisher', auth));
    await (await credentials(host)).setPassword(auth);
    return;
  }
  const list = command === 'sites';
  const data = await result(await request(host, list ? 'sites' : 'publisher', await authorization(host)));
  if (list) for (const site of data.sites) console.log(site.id);
  else console.log(data.name);
}

main().catch(error => {
  console.error(error.code?.startsWith('ERR_PARSE_ARGS') ? 'Invalid command arguments.' : error.message);
  process.exitCode = 1;
});
