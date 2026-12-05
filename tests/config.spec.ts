import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { readConfig } from '../src/server/config.ts';

test('reads typed environment defaults and ignores unrelated variables', () => {
  const config = readConfig({ PATH: 'ignored', PORT: '4523' });

  expect(config).toMatchObject({
    port: 4523,
    bind: '127.0.0.1',
    trustProxy: false,
    mcpEnabled: true,
    dataDir: resolve('.local/sites'),
    authFile: resolve('.local/auth.json'),
  });
  expect(config.adminOrigin.origin).toBe('http://localhost:4523');
  expect(config.siteOrigin.origin).toBe(config.adminOrigin.origin);
});

test('reads deployment origins, paths, and flags from the environment', () => {
  const config = readConfig({
    HOST: '0.0.0.0',
    GS_ADMIN_ORIGIN: 'https://publish.example.test/',
    GS_SITE_ORIGIN: 'https://sites.example.test',
    GS_TRUST_PROXY: 'true',
    GS_MCP_DISABLED: 'true',
    GS_DATA_DIR: '.local/test-sites',
    GS_AUTH_FILE: '.local/test-auth.json',
  });

  expect(config).toMatchObject({
    port: 4521,
    bind: '0.0.0.0',
    trustProxy: true,
    mcpEnabled: false,
    dataDir: resolve('.local/test-sites'),
    authFile: resolve('.local/test-auth.json'),
  });
  expect(config.adminOrigin.origin).toBe('https://publish.example.test');
  expect(config.siteOrigin.origin).toBe('https://sites.example.test');
});

test('rejects invalid environment values with variable names and without credentials', () => {
  const read = () => readConfig({
    PORT: '65536',
    GS_TRUST_PROXY: 'TRUE',
    GS_MCP_DISABLED: '1',
    GS_AUTH_FILE: '',
    GS_ADMIN_ORIGIN: 'https://user:private-value@publish.example.test',
    GS_SITE_ORIGIN: 'http://sites.example.test',
  });

  for (const name of ['PORT', 'GS_ADMIN_ORIGIN', 'GS_SITE_ORIGIN', 'GS_TRUST_PROXY', 'GS_MCP_DISABLED', 'GS_AUTH_FILE']) {
    expect(read).toThrow(name);
  }
  expect(read).not.toThrow(/private-value/);
  expect(() => readConfig({ HOST: '0.0.0.0' })).toThrow(/GS_ADMIN_ORIGIN.*outside loopback/);
  expect(() => readConfig({ GS_ADMIN_ORIGIN: 'https://publish.example.test/site' })).toThrow(/GS_ADMIN_ORIGIN.*without a path/);
});
