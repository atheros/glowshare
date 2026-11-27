import { isIP, SocketAddress } from 'node:net';

export const rateLimits = {
  dashboard: { burst: 120, perMinute: 240 },
  published: { burst: 300, perMinute: 600 },
  login: { burst: 8, perMinute: 8 },
  basicAuth: { burst: 12, perMinute: 12 },
};

export class RateLimited extends Error {
  readonly retryAfter: number;

  constructor(retryAfter: number) {
    super(`Too many requests. Try again in ${retryAfter} ${retryAfter === 1 ? 'second' : 'seconds'}.`);
    this.retryAfter = retryAfter;
  }
}

const maxTrackedClients = 4096;
const minute = 60_000;

export function createRateLimit({ burst, perMinute }: { burst: number; perMinute: number }) {
  const refillMs = minute / perMinute;
  const clients = new Map<string, { tokens: number; updatedAt: number }>();
  const overflow = { tokens: burst, updatedAt: 0 };
  let nextCleanup = 0;

  return (client: string | null, now = performance.now()) => {
    if (client === null) return;
    if (now >= nextCleanup) {
      for (const [key, bucket] of clients) {
        if (now - bucket.updatedAt >= burst * refillMs) clients.delete(key);
      }
      nextCleanup = now + minute;
    }

    let bucket = clients.get(client);
    if (!bucket) {
      if (clients.size >= maxTrackedClients) bucket = overflow;
      else {
        bucket = { tokens: burst, updatedAt: now };
        clients.set(client, bucket);
      }
    }

    bucket.tokens = Math.min(burst, bucket.tokens + (now - bucket.updatedAt) / refillMs);
    bucket.updatedAt = now;
    if (bucket.tokens < 1) throw new RateLimited(Math.ceil((1 - bucket.tokens) * refillMs / 1000));
    bucket.tokens -= 1;
  };
}

function addressKey(address: string | undefined) {
  if (!address) return undefined;
  const version = isIP(address);
  if (version === 4) return address;
  if (version !== 6) return undefined;

  const ipv6 = SocketAddress.parse(`[${address.split('%', 1)[0]}]:0`)?.address;
  if (!ipv6) return undefined;
  if (ipv6 === '::1') return ipv6;
  if (ipv6.startsWith('::ffff:')) return ipv6.slice(7);

  const [left, right] = ipv6.split('::');
  const groups = left ? left.split(':') : [];
  if (right !== undefined) {
    const tail = right ? right.split(':') : [];
    groups.push(...Array<string>(8 - groups.length - tail.length).fill('0'), ...tail);
  }
  return `${groups.slice(0, 4).join(':')}::/64`;
}

export function rateLimitClient(remoteAddress: string | undefined, options: { forwardedFor?: string; exemptLoopback: boolean }) {
  const { forwardedFor, exemptLoopback } = options;
  const forwardedAddress = forwardedFor?.slice(forwardedFor.lastIndexOf(',') + 1).trim();
  const forwardedClient = addressKey(forwardedAddress);
  if (forwardedClient) return forwardedClient;
  const client = addressKey(remoteAddress) ?? 'unknown';
  if (exemptLoopback && (client === '127.0.0.1' || client === '::1')) return null;
  return client;
}
