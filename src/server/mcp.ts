import { Readable } from 'node:stream';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { mcpUploadLimit, siteSlugSchema, updateModeSchema } from '../shared/contracts.ts';
import { appVersion } from '../shared/version.ts';
import { PublishError } from './files.ts';
import type { Storage } from './storage.ts';

const fileContentSchema = z.string().transform((value, ctx) => {
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) {
    ctx.addIssue({ code: 'custom', message: 'Supply each file as standard padded Base64.' });
    return z.NEVER;
  }
  return bytes;
});

export async function handleMcp(request: Request, name: string, storage: Storage) {
  const server = new McpServer({ name: 'glowshare', version: appVersion });
  const maxBase64Length = Math.ceil(mcpUploadLimit / 3) * 4;
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true, maxRequestBodySize: maxBase64Length + 32_768 });

  server.registerTool('list_sites', {
    description: 'List sites this publisher can update.',
    annotations: { readOnlyHint: true },
  }, () => {
    const sites = storage.list().filter(site => site.enabled && site.publishers.includes(name)).map(({ id, url, expiresAt }) => ({ id, url, expiresAt }));
    return { content: [{ type: 'text', text: JSON.stringify(sites) }], structuredContent: { sites } };
  });

  server.registerTool('publish_files', {
    description: 'Add individual files, merge a ZIP, or replace a granted site. Supply file data as Base64.',
    inputSchema: {
      siteId: siteSlugSchema,
      mode: updateModeSchema,
      files: z.array(z.object({ name: z.string().min(1).max(600), base64: z.string().max(maxBase64Length) })).min(1).max(1000),
    },
  }, async ({ siteId, mode, files }) => {
    try {
      const site = storage.find(siteId);
      if (!site?.enabled || !site.publishers.includes(name)) throw new PublishError('You cannot publish to this site.', 403);
      let total = 0;
      const uploads = files.map(({ name, base64 }) => {
        const content = fileContentSchema.safeParse(base64);
        if (!content.success) throw new PublishError(content.error.issues[0].message);
        const bytes = content.data;
        total += bytes.length;
        if (total > mcpUploadLimit) throw new PublishError('MCP uploads are limited to 16 MiB.');
        return { name, bytes: bytes.length, open: async () => Readable.from(bytes) };
      });
      const { id, url, files: count, bytes } = await storage.publish({ id: siteId, mode, uploads, publisher: name });
      const result = { id, url, files: count, bytes };
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      if (!(error instanceof PublishError)) {
        console.error(error);
        return { isError: true, content: [{ type: 'text', text: 'Could not publish the files. Try again.' }] };
      }
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });

  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
