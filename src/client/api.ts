import { z } from 'zod';
import { dashboardSchema, siteSchema, type Site } from '../shared/contracts.ts';

export const workspaceSchema = dashboardSchema.extend({ publishingEnabled: z.boolean() });
export type WorkspaceData = z.infer<typeof workspaceSchema>;

export class RequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function errorMessage(error: unknown) {
  return error instanceof RequestError ? error.message : 'Could not reach GlowShare. Try again.';
}

const errorSchema = z.object({ error: z.string() });

function parseResponse<T>(schema: z.ZodType<T>, value: unknown, status: number, fallback: string): T {
  if (status < 200 || status >= 300) {
    const parsed = errorSchema.safeParse(value);
    throw new RequestError(parsed.success ? parsed.data.error : fallback, status);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new RequestError('GlowShare sent an invalid response. Try again.', status);
  return parsed.data;
}

export async function api<T>(path: string, schema: z.ZodType<T>, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const value = response.status === 204 ? undefined : await response.json().catch(() => null);
  return parseResponse(schema, value, response.status, 'The request failed. Try again.');
}

export function upload(path: string, form: FormData, progress: (percentage: number) => void): Promise<Site> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', `/api${path}`);
    request.responseType = 'json';
    request.upload.onprogress = event => { if (event.lengthComputable) progress(Math.floor(event.loaded / event.total * 100)); };
    request.upload.onload = () => progress(100);
    request.onload = () => {
      try { resolve(parseResponse(siteSchema, request.response, request.status, 'The upload failed. Try again.')); }
      catch (error) { reject(error); }
    };
    request.onerror = () => reject(new RequestError('The connection dropped. Try the upload again.', 0));
    request.send(form);
  });
}
