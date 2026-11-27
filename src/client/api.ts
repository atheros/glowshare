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

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new RequestError(result?.error ?? 'The request failed. Try again.', response.status);
  return result;
}

export function upload<T>(path: string, form: FormData, progress: (percentage: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', `/api${path}`);
    request.responseType = 'json';
    request.upload.onprogress = event => { if (event.lengthComputable) progress(Math.floor(event.loaded / event.total * 100)); };
    request.upload.onload = () => progress(100);
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve(request.response);
      else reject(new RequestError(request.response?.error ?? 'The upload failed. Try again.', request.status));
    };
    request.onerror = () => reject(new RequestError('The connection dropped. Try the upload again.', 0));
    request.send(form);
  });
}
