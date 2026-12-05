import { createHash } from 'node:crypto';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { z } from 'zod';
import { defaultSiteSecurity, siteSecuritySchema, type SiteSecurity } from '../shared/contracts.ts';
import { PublishError } from './files.ts';

export const legacySiteSecurity: SiteSecurity = { ...defaultSiteSecurity, mode: 'report-only' };
export const maxHashedHtmlBytes = 4 * 1024 ** 2;
const maxInlineBlocks = 48;
const exactOrigin = /^(?:https|wss):\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::[0-9]{1,5})?\/?$/i;
const policySchema = z.strictObject({
  ...siteSecuritySchema.shape,
  javaScriptEvaluation: z.boolean().default(false),
}).transform(({ connections: entries, ...policy }, ctx) => {
  const connections = new Set<string>();
  for (const entry of entries) {
    const url = exactOrigin.test(entry) ? URL.parse(entry) : null;
    if (!url || url.port === '0') {
      ctx.addIssue({ code: 'custom', message: 'Enter one HTTPS or WSS origin per line, with no paths, credentials, or wildcards.' });
      return z.NEVER;
    }
    connections.add(url.origin);
  }
  return { ...policy, connections: [...connections], webAssembly: policy.webAssembly || policy.javaScriptEvaluation };
});

export function parseSiteSecurity(input: unknown): SiteSecurity {
  const parsed = policySchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new PublishError(issue.code === 'custom' ? issue.message : 'Check the security options and use up to 12 connection origins.');
}

function inlineHashes(html: Buffer) {
  const scripts = new Set<string>();
  const styles = new Set<string>();
  const nodes: DefaultTreeAdapterTypes.Node[] = [parse(html.toString('utf8'))];
  while (nodes.length && scripts.size + styles.size < maxInlineBlocks) {
    const node = nodes.pop()!;
    if ('tagName' in node && (node.tagName === 'script' || node.tagName === 'style')) {
      if (node.tagName === 'script' && node.attrs.some(attr => attr.name === 'src' || attr.name === 'href')) continue;
      const text = node.childNodes.map(child => 'value' in child ? child.value : '').join('');
      if (text) {
        const hashes = node.tagName === 'script' ? scripts : styles;
        hashes.add(`'sha256-${createHash('sha256').update(text).digest('base64')}'`);
      }
      continue;
    }
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) nodes.push(node.childNodes[i]);
    }
  }
  return { scripts, styles };
}

export function contentPolicy(policy: SiteSecurity, html?: Buffer) {
  const { scripts, styles } = html ? inlineHashes(html) : { scripts: [], styles: [] };
  const scriptSources = ["'self'", ...scripts];
  if (policy.javaScriptEvaluation) scriptSources.push("'unsafe-eval'");
  else if (policy.webAssembly) scriptSources.push("'wasm-unsafe-eval'");
  return [
    "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'", "form-action 'self'",
    `script-src ${scriptSources.join(' ')}`,
    ["style-src 'self'", ...styles].join(' '),
    ["connect-src 'self'", ...policy.connections].join(' '),
    policy.crossOriginIsolation ? "worker-src 'self' blob:" : "worker-src 'self'",
  ].join('; ');
}
