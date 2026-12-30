import { z } from 'zod';

export const maxSlugLength = 60;
const slugError = 'Use lowercase letters, numbers and single hyphens in the site URL.';
export const siteSlugSchema = z.string().max(maxSlugLength, slugError).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, slugError);
export const publishSlugSchema = z.string().trim().transform(slug => slug || undefined).pipe(siteSlugSchema.optional());
export const uploadLimit = 128 * 1024 ** 2;
export const mcpUploadLimit = 16 * 1024 ** 2;
export const expiryWarningMs = 24 * 60 * 60 * 1000;

export const updateModeSchema = z.enum(['add', 'merge', 'replace']);
export type UpdateMode = z.infer<typeof updateModeSchema>;

export const siteSecuritySchema = z.object({
  mode: z.enum(['enforce', 'report-only']),
  connections: z.array(z.string().trim().min(1).max(268)).max(12),
  webAssembly: z.boolean(),
  javaScriptEvaluation: z.boolean(),
  crossOriginIsolation: z.boolean(),
});
export type SiteSecurity = z.infer<typeof siteSecuritySchema>;

export const defaultSiteSecurity: SiteSecurity = {
  mode: 'enforce', connections: [], webAssembly: false, javaScriptEvaluation: false, crossOriginIsolation: false,
};

export const siteSettingsSchema = z.strictObject({
  viewers: z.union([z.array(z.string()), z.literal('public')]).nullable(),
  publishers: z.array(z.string()),
  expiresAt: z.iso.datetime().nullable(),
});
export type SiteSettings = z.infer<typeof siteSettingsSchema>;

const httpUrl = z.url({ protocol: /^https?$/ });
export const siteSchema = z.object({
  ...siteSettingsSchema.shape,
  enabled: z.boolean(),
  siteAccounts: z.array(z.string()),
  id: siteSlugSchema,
  url: httpUrl,
  files: z.int().nonnegative(),
  bytes: z.int().nonnegative(),
  updatedAt: z.iso.datetime(),
  security: siteSecuritySchema,
});
export type Site = z.infer<typeof siteSchema>;

export const dashboardSchema = z.object({
  admin: z.string().min(1),
  siteOrigin: httpUrl,
  mcpEnabled: z.boolean(),
  viewers: z.array(z.string()),
  defaultViewers: z.array(z.string()),
  publishers: z.array(z.string()),
  sites: z.array(siteSchema),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

export const okSchema = z.object({ ok: z.literal(true) });
export const emptyResponseSchema = z.undefined();
