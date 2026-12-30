import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input, InputGroup } from '@ui-sdk/react/input';
import { createToaster, Toast, ToastRegion, ToastTitle } from '@ui-sdk/react/toast';
import { ArrowUpRight, Check, ChevronDown, CircleAlert, Clock3, Copy, Globe2, Layers3, LockKeyhole, LogOut, Upload, Zap } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { defaultSiteSecurity, expiryWarningMs, maxSlugLength, okSchema, publishSlugSchema, type Site, type SiteSettings } from '../shared/contracts.ts';
import { type WorkspaceData as Dashboard, api, errorMessage, RequestError, upload } from './api.ts';
import { Brand } from './brand.tsx';
import { AccessFields, FilePicker, formatBytes, settingsFromForm, uploadError, UploadProgress } from './fields.tsx';
import { ManageSite } from './manage.tsx';
import { SecurityFields, securityFromForm } from './security.tsx';

function PublishForm({ dashboard, published, signedOut, files, setFiles }: {
  dashboard: Dashboard; published: (site: Site) => void; signedOut: () => void;
  files: File[]; setFiles: (files: File[]) => void;
}) {
  const [settings, setSettings] = useState<SiteSettings>({ viewers: null, publishers: [], expiresAt: null });
  const [slug, setSlug] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const busy = progress !== null;
  const parsedSlug = publishSlugSchema.safeParse(slug);

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const problem = uploadError(files, 'replace');
      if (problem) return setError(problem);
      if (!parsedSlug.success) return setError(parsedSlug.error.issues[0].message);
      setError('');
      const form = new FormData();
      if (parsedSlug.data) form.set('slug', parsedSlug.data);
      form.set('settings', JSON.stringify(settingsFromForm(event.currentTarget, settings)));
      form.set('security', JSON.stringify(securityFromForm(event.currentTarget)));
      for (const file of files) form.append('files', file);
      setProgress(0);
      published(await upload('/sites', form, setProgress));
    } catch (error) {
      if (error instanceof RequestError && error.status === 401) signedOut();
      else setError(errorMessage(error));
    } finally { setProgress(null); }
  }

  return <section className="publish-card" aria-labelledby="publish-heading">
    <div className="card-heading"><div className="section-icon"><Upload size={19} /></div><div><h2 id="publish-heading">New publication</h2><p>Upload a prebuilt site or a single file.</p></div></div>
    <form onSubmit={event => { void publish(event); }}>
      <div className="publish-grid">
        <div><p className="field-label">Site files</p><FilePicker files={files} busy={busy} onChange={next => { setFiles(next); setError(''); }} /></div>
        <div className="publish-settings">
          <Field disabled={busy}>
            <FieldLabel className="field-label">Link slug <span className="optional">Optional</span></FieldLabel>
            <InputGroup className="slug-input"><span aria-hidden="true">/s/</span><Input value={slug} onValueChange={next => { setSlug(next); setError(''); }}
              placeholder="my-site" maxLength={maxSlugLength} autoCapitalize="none" spellCheck={false} /></InputGroup>
            <FieldDescription className="field-help">{parsedSlug.success && parsedSlug.data ? `${dashboard.siteOrigin}/s/${parsedSlug.data}/` : 'Leave blank to generate a link.'}</FieldDescription>
          </Field>
          <AccessFields dashboard={dashboard} value={settings} onChange={setSettings} busy={busy} />
          <Collapsible className="publish-security" disabled={busy}>
            <CollapsibleTrigger><ChevronDown size={14} aria-hidden="true" />Site security</CollapsibleTrigger>
            <CollapsiblePanel keepMounted><SecurityFields value={defaultSiteSecurity} busy={busy} /></CollapsiblePanel>
          </Collapsible>
        </div>
      </div>
      <div className="publish-footer">
        <div className="publish-feedback">
          {error ? <p className="error" role="alert"><CircleAlert size={17} />{error}</p> : <UploadProgress value={progress} applying="Publishing site…" />}
        </div>
        <Button type="submit" className="button primary" disabled={busy} data-agent-confirm={settings.viewers === 'public' ? 'Publish all uploaded files publicly.' : undefined}>
          <Zap size={17} fill="currentColor" />{busy ? 'Publishing…' : 'Publish site'}
        </Button>
      </div>
    </form>
  </section>;
}

function accessLabel(site: Site, dashboard: Dashboard) {
  if (site.viewers === 'public') return 'Public';
  if (site.viewers === null && !site.siteAccounts.length) return 'Default access';
  const workspaceViewers = (site.viewers ?? dashboard.defaultViewers).filter(name => dashboard.viewers.includes(name));
  const count = new Set([...site.siteAccounts, ...workspaceViewers]).size;
  return count ? `${count} ${count === 1 ? 'viewer' : 'viewers'}` : 'No viewers';
}

function SiteRow({ site, dashboard, now, saved, deleted, signedOut, copied, copyLink }: {
  site: Site; dashboard: Dashboard; now: number; saved: (site: Site, message: string) => void; deleted: (site: Site) => void;
  signedOut: () => void; copied: boolean; copyLink: () => Promise<void>;
}) {
  const expires = site.expiresAt ? new Date(site.expiresAt) : null;
  const soon = expires && expires.getTime() - now <= expiryWarningMs;
  const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const AccessIcon = site.viewers === 'public' ? Globe2 : LockKeyhole;
  return <li id={`site-${site.id}`} className="site-row">
    <div className="site-identity">
      <div className="site-icon"><Globe2 size={21} strokeWidth={1.6} /></div>
      <div className="site-details"><h3>{site.id}</h3><p title={site.url}>{site.url}</p></div>
    </div>
    <div className="site-meta">
      <span className="site-tag"><AccessIcon size={13} />{accessLabel(site, dashboard)}</span>
      {expires && <span className={`site-tag${soon ? ' expiring' : ''}`}><Clock3 size={13} /><time dateTime={site.expiresAt!}>Expires {dateTime.format(expires)}</time></span>}
      <span className="file-meta">{site.files} {site.files === 1 ? 'file' : 'files'} · {formatBytes(site.bytes)}</span>
    </div>
    <div className="site-actions">
      <Button render={<a href={site.url} target="_blank" rel="noopener noreferrer" />} className="button quiet">Open <ArrowUpRight size={15} /></Button>
      <Button className="button quiet" onClick={copyLink}>
        <span className="copy-link-label">
          <span aria-hidden={copied}>Copy link</span>
          <span aria-hidden={!copied}>Copied</span>
        </span>
        {copied ? <Check size={15} /> : <Copy size={15} />}
      </Button>
      <ManageSite site={site} dashboard={dashboard} saved={saved} deleted={deleted} signedOut={signedOut} />
    </div>
  </li>;
}

export default function Workspace({ initial, signedOut }: { initial: Dashboard; signedOut: () => void }) {
  const [path, setPath] = useState(location.pathname);
  const [files, setFiles] = useState<File[]>([]);
  const publishing = path === '/dashboard/publish';
  useEffect(() => {
    function syncPath() { setPath(location.pathname); }
    window.addEventListener('popstate', syncPath);
    return () => window.removeEventListener('popstate', syncPath);
  }, []);

  function startPublication(selection: File[]) {
    setFiles(selection);
    history.pushState(null, '', '/dashboard/publish');
    setPath(location.pathname);
    requestAnimationFrame(() => document.querySelector('h1')?.focus());
  }

  const [dashboard, setDashboard] = useState(initial);
  const [now, setNow] = useState(Date.now);
  const [lastPublication, setLastPublication] = useState<{ key: number; siteId: string | null }>({ key: 0, siteId: null });
  const [toast] = useState(() => createToaster());
  const [copied, setCopied] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const sitesHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);
  useEffect(() => () => { toast.dismiss(); }, [toast]);
  useEffect(() => {
    if (lastPublication.siteId) {
      document.getElementById(`site-${lastPublication.siteId}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [lastPublication]);
  useEffect(() => {
    let nextUpdate = Infinity;
    for (const site of dashboard.sites) {
      if (!site.expiresAt) continue;
      const expiry = Date.parse(site.expiresAt);
      const warning = expiry - expiryWarningMs;
      nextUpdate = Math.min(nextUpdate, warning > now ? warning : expiry);
    }
    if (!Number.isFinite(nextUpdate)) return;
    const timeout = window.setTimeout(() => {
      const currentTime = Date.now();
      setNow(currentTime);
      setDashboard(previous => {
        const sites = previous.sites.filter(site => !site.expiresAt || Date.parse(site.expiresAt) > currentTime);
        return sites.length === previous.sites.length ? previous : { ...previous, sites };
      });
    }, Math.max(1, Math.min(nextUpdate - Date.now(), 2_147_483_647)));
    return () => window.clearTimeout(timeout);
  }, [dashboard.sites, now]);

  function notify(message: string, type: 'success' | 'error' = 'success') {
    toast.dismiss();
    toast(message, { type, duration: 6000 });
  }

  function save(site: Site, message: string) {
    setNow(Date.now());
    setDashboard(previous => ({ ...previous, sites: [site, ...previous.sites.filter(other => other.id !== site.id)] }));
    notify(message);
  }

  function deleteSite(site: Site) {
    setDashboard(previous => ({ ...previous, sites: previous.sites.filter(other => other.id !== site.id) }));
    notify(`Deleted ${site.id}.`);
    requestAnimationFrame(() => sitesHeading.current?.focus());
  }

  async function copyLink(site: Site) {
    try {
      await navigator.clipboard.writeText(site.url);
      setCopied(site.id);
      notify(`Copied the link to ${site.id}.`);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(null), 2200);
    } catch { notify('Clipboard unavailable. Copy the URL from the site row.', 'error'); }
  }

  async function signOut() {
    setSigningOut(true);
    try { await api('/logout', okSchema, 'POST'); signedOut(); }
    catch (error) {
      if (error instanceof RequestError && error.status === 401) signedOut();
      else notify(errorMessage(error), 'error');
    } finally { setSigningOut(false); }
  }

  return <>
    <header className="topbar"><div className="topbar-inner"><Brand />
      <nav aria-label="Workspace">
        <a href="/dashboard" aria-current={path === '/dashboard' ? 'page' : undefined}>Dashboard</a>
        <a href="/dashboard/publish" aria-current={publishing ? 'page' : undefined}>Publish</a>
      </nav>
      <div className="account"><span className="avatar" aria-hidden="true">{dashboard.admin[0].toUpperCase()}</span><span className="account-name">{dashboard.admin}</span>
      <Button className="button quiet" onClick={signOut} disabled={signingOut}><LogOut size={16} />Sign out</Button></div></div></header>
    <main className="workspace">
      {publishing ? <>
        <div className="workspace-heading"><h1 tabIndex={-1}>Publish &amp; share.</h1><p className="lead">Share static builds with the people you choose.</p></div>
        <PublishForm key={lastPublication.key} dashboard={dashboard} files={files} setFiles={setFiles} signedOut={signedOut} published={site => {
          save(site, `Published ${site.id}.`);
          setFiles([]);
          setLastPublication(previous => ({ key: previous.key + 1, siteId: site.id }));
        }} />
      </> : <>
        <div className="workspace-heading overview-heading">
          <h1>Dashboard</h1>
          <Button className="button primary" onClick={() => startPublication([])}><Upload size={17} />Publish site</Button>
        </div>
        <FilePicker compact files={[]} onChange={startPublication} />
      </>}
      <section className="sites" aria-labelledby="sites-heading">
        <div className="sites-heading"><h2 id="sites-heading" ref={sitesHeading} tabIndex={-1}>Published sites</h2><span className="site-count" aria-label={`${dashboard.sites.length} sites`}>{dashboard.sites.length}</span></div>
        {dashboard.sites.length ? <ul className="site-list">{dashboard.sites.map(site => <SiteRow key={site.id} site={site} dashboard={dashboard} now={now} saved={save} deleted={deleteSite} signedOut={signedOut}
          copied={copied === site.id} copyLink={() => copyLink(site)} />)}</ul> : <div className="site-empty"><div className="site-icon"><Layers3 size={21} /></div><div><h3>No sites published yet</h3><p>Your shared links will appear here.</p></div></div>}
      </section>
    </main>
    <ToastRegion toaster={toast} className="notice-region" maxVisible={1}>
      {entry => <Toast className="notice">
        <span className="notice-symbol" aria-hidden="true">{entry.type === 'error' ? <CircleAlert size={17} /> : <Check size={17} />}</span>
        <ToastTitle />
      </Toast>}
    </ToastRegion>
  </>;
}
