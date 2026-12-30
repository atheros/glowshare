import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Ajv } from 'ajv';
import schema from '../schema.json' with { type: 'json' };

interface Target { host: string; site: string; source?: string }
interface Config { targets: Record<string, Target>; source?: string; defaultTarget?: string }

const validate = new Ajv({ ownProperties: true }).compile<Config>(schema);

export function origin(host: string, field = 'host') {
  const url = URL.parse(host);
  if (!url || !/^https?:\/\/[^@/\\?#\s]+\/?$/.test(host) ||
      (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error(`${field} must be an HTTPS origin or local development origin.`);
  }
  return url.origin;
}

export function parseConfig(value: unknown) {
  if (!validate(value)) {
    const error = validate.errors![0];
    const key = error.params.additionalProperty ?? error.params.missingProperty ?? error.propertyName;
    throw new Error(`.glowshare.json${error.instancePath}${key === undefined ? '' : '/' + key} ${error.message}`);
  }
  for (const [name, target] of Object.entries(value.targets)) {
    target.host = origin(target.host, `targets.${name}.host`);
  }
  if (value.defaultTarget && !Object.hasOwn(value.targets, value.defaultTarget)) {
    throw new Error(`Unknown defaultTarget. Choose from ${Object.keys(value.targets).join(', ')}.`);
  }
  return value;
}

export async function destination(cwd: string, target?: string, source?: string) {
  let directory = cwd;
  let raw: string;
  for (;;) {
    try {
      raw = await readFile(join(directory, '.glowshare.json'), 'utf8');
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Cannot read .glowshare.json.');
      if (directory === dirname(directory)) throw new Error('No .glowshare.json found.');
      directory = dirname(directory);
    }
  }
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new Error('Invalid JSON in .glowshare.json.'); }
  const config = parseConfig(value);
  const names = Object.keys(config.targets);
  const name = target ?? config.defaultTarget ?? (names.length === 1 ? names[0] : undefined);
  if (!name || !Object.hasOwn(config.targets, name)) throw new Error(`Choose --target from ${names.join(', ')}.`);
  const selected = config.targets[name];
  const path = source ?? selected.source ?? config.source;
  return { ...selected, name, path: path?.trim() ? resolve(source === undefined ? directory : cwd, path) : undefined };
}
