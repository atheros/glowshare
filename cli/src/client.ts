import { setTimeout as sleep } from 'node:timers/promises';
import { origin } from './config.ts';

type Destination = { name: string; host: string; site: string };
const idPattern = /^dep_[a-zA-Z0-9_-]+$/;

export async function request(host: string, route: string, authorization: string, body?: FormData, signal?: AbortSignal) {
  return fetch(`${host}/api/v1/${route}`, {
    headers: { authorization }, method: body ? 'POST' : 'GET', body, redirect: 'manual', signal,
  }).catch(() => {
    throw new Error(body ? 'Upload outcome unknown. Check before resubmitting.' : 'Cannot reach the publishing API.');
  });
}

export async function result(response: Response) {
  if (!response.ok) throw new Error(`Publishing API returned HTTP ${response.status}.`);
  return response.json().catch(() => { throw new Error('Invalid publishing response.'); });
}

export async function submit(target: Destination, auth: string, data: Uint8Array) {
  const form = new FormData();
  form.set('archive', new Blob([new Uint8Array(data)], { type: 'application/zip' }), 'site.zip');
  const response = await request(target.host, `sites/${target.site}/deployments`, auth, form);
  const { id } = await result(response);
  if (response.status !== 202 || typeof id !== 'string' || !idPattern.test(id)) {
    throw new Error('Upload outcome unknown. Check before resubmitting.');
  }
  return id;
}

function retryDelay(response: Response) {
  const retry = response.headers.get('retry-after');
  if (!retry) return 0;
  return /^\d+$/.test(retry) ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - Date.now()) || 0;
}

async function probe(site: string, status: { url: string; revision: string; proof?: string }, signal: AbortSignal) {
  const { url, revision, proof } = status;
  const parsed = URL.parse(url);
  if (!parsed || url !== `${origin(parsed.origin)}/s/${site}/` || !revision) throw new Error('Invalid site verification response.');
  const headers: Record<string, string> = { 'Cache-Control': 'no-cache' };
  if (proof) headers['X-GlowShare-Proof'] = proof;
  const response = await fetch(url, { method: 'HEAD', headers, cache: 'no-store', redirect: 'manual', signal }).catch(() => null);
  return {
    verified: response?.status === (proof ? 204 : 200) && response.headers.get('X-GlowShare-Revision') === revision,
    retry: response ? retryDelay(response) : 0,
  };
}

export async function check(target: Destination, auth: string, id: string, wait: boolean, timeout: number) {
  if (!idPattern.test(id)) throw new Error('Invalid deployment ID.');
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  const deadline = AbortSignal.timeout(timeout * 1000);
  const signal = AbortSignal.any([controller.signal, deadline]);
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    let delay = 250;
    while (!signal.aborted) {
      const response = await request(target.host, `sites/${target.site}/deployments/${id}`, auth, undefined, signal)
        .catch(error => { if (!wait) throw error; return null; });
      let retry = response ? retryDelay(response) : 0;
      if (response && (!wait || (response.status !== 429 && response.status < 500))) {
        const status = await result(response);
        const { state } = status;
        if (status.id !== id || !['queued', 'publishing', 'published', 'failed', 'superseded'].includes(state)) {
          throw new Error('Invalid deployment status.');
        }
        if (state === 'failed' || state === 'superseded') throw new Error(`Deployment ${state}.`);
        if (!wait) return { id, state };
        if (state === 'published') {
          const verification = await probe(target.site, status, signal);
          if (verification.verified && !signal.aborted) return { id, state, url: status.url as string };
          retry = Math.max(retry, verification.retry);
        }
      }
      await sleep(Math.min(2_147_483_647, Math.max(delay, retry)), undefined, { signal });
      delay = Math.min(delay * 2, 3000);
    }
    throw new Error('Stopped.');
  } catch (error) {
    if (!signal.aborted) throw error;
    throw new Error(`${deadline.aborted ? 'Timed out' : 'Interrupted'}. Resume with glowshare status ${id} --target ${target.name} --wait`);
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
