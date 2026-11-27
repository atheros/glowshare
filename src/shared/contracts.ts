export const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const maxSlugLength = 60;
export const uploadLimit = 128 * 1024 ** 2;
export const mcpUploadLimit = 16 * 1024 ** 2;
export const expiryWarningMs = 24 * 60 * 60 * 1000;

export type UpdateMode = 'add' | 'merge' | 'replace';
export const securityModes = ['enforce', 'report-only'] as const;

export interface SiteSecurity {
  mode: typeof securityModes[number];
  connections: string[];
  webAssembly: boolean;
  javaScriptEvaluation: boolean;
  crossOriginIsolation: boolean;
}

export const defaultSiteSecurity: SiteSecurity = {
  mode: 'enforce', connections: [], webAssembly: false, javaScriptEvaluation: false, crossOriginIsolation: false,
};

export interface SiteSettings {
  viewers: string[] | null;
  publishers: string[];
  expiresAt: string | null;
}

export interface Site extends SiteSettings {
  id: string;
  url: string;
  files: number;
  bytes: number;
  updatedAt: string;
  security: SiteSecurity;
}

export interface Dashboard {
  admin: string;
  siteOrigin: string;
  mcpEnabled: boolean;
  viewers: string[];
  defaultViewers: string[];
  publishers: string[];
  sites: Site[];
}
