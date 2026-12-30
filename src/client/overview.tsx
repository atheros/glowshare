import { Button } from '@ui-sdk/react/button';
import { ArrowUpRight, Clock3, Globe2, HardDrive, Layers3, Server, Upload } from 'lucide-react';
import { expiryWarningMs, type Site } from '../shared/contracts.ts';
import type { WorkspaceData } from './api.ts';
import { FilePicker, formatBytes } from './fields.tsx';

export function expiring(site: Site, now: number) {
  return !!site.expiresAt && Date.parse(site.expiresAt) - now <= expiryWarningMs;
}

export function Overview({ dashboard, now, publish }: {
  dashboard: WorkspaceData; now: number; publish: (files: File[]) => void;
}) {
  const { sites, siteOrigin, mcpEnabled, publishingEnabled } = dashboard;
  const publicCount = sites.filter(site => site.enabled && site.viewers === 'public').length;
  const due = sites.filter(site => expiring(site, now)).length;
  const bytes = sites.reduce((sum, site) => sum + site.bytes, 0);
  const files = sites.reduce((sum, site) => sum + site.files, 0);
  return <>
    <div className="workspace-heading overview-heading">
      <h1>Dashboard</h1>
      <Button className="button primary" onClick={() => publish([])}><Upload size={17} />Publish site</Button>
    </div>
    <section className="metrics" aria-label="Site overview">
      <a href="/dashboard/sites">
        <span><Layers3 />Total sites<ArrowUpRight /></span>
        <strong>{sites.length}</strong>
      </a>
      <a href="/dashboard/sites?filter=public">
        <span><Globe2 />Public sites<ArrowUpRight /></span>
        <strong>{publicCount}</strong>
      </a>
      <a href="/dashboard/sites?filter=expiring" className={due ? 'due' : undefined}>
        <span><Clock3 />Expiring in 24h<ArrowUpRight /></span>
        <strong>{due}</strong>
      </a>
      <div>
        <span><HardDrive />Site storage</span>
        <strong>{formatBytes(bytes)}</strong> <small>{files.toLocaleString()} {files === 1 ? 'file' : 'files'}</small>
      </div>
    </section>
    <div className="overview-panels">
      <section aria-label="Quick publish">
        <FilePicker compact files={[]} onChange={publish} />
      </section>
      <section className="instance" aria-labelledby="instance-heading">
        <h2 id="instance-heading"><Server size={18} />Installation</h2>
        <dl>
          <dt>Share origin</dt><dd>{siteOrigin}</dd>
          <dt>Workspace viewers</dt><dd>{dashboard.viewers.length} ({dashboard.defaultViewers.length} by default)</dd>
          <dt>Publishing API</dt><dd>{publishingEnabled ? 'Enabled' : 'Off'}</dd>
          <dt>MCP</dt><dd>{mcpEnabled ? 'Enabled' : 'Off'}</dd>
        </dl>
      </section>
    </div>
  </>;
}
