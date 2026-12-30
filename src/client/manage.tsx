import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger } from '@ui-sdk/react/alert-dialog';
import { Button } from '@ui-sdk/react/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@ui-sdk/react/dialog';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import { FolderOpen, Settings2, ShieldCheck, Trash2, Users, X } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { emptyResponseSchema, siteSchema, type Site, type SiteSettings, type UpdateMode } from '../shared/contracts.ts';
import { DeploymentTokens } from './tokens.tsx';
import { type WorkspaceData as Dashboard, api, errorMessage, RequestError, upload } from './api.ts';
import { AccessFields, CheckField, FilePicker, settingsFromForm, uploadError, UploadProgress } from './fields.tsx';
import { SecurityFields, securityFromForm } from './security.tsx';

const modes = [
  { id: 'add', label: 'Add files', help: 'Keep the existing files and add new ones.', submit: 'Add files to site' },
  { id: 'merge', label: 'Merge ZIP', help: 'Overwrite matching files and keep the rest.', submit: 'Merge ZIP into site' },
  { id: 'replace', label: 'Replace site', help: 'Remove all existing files and publish this upload at the same URL.', submit: 'Replace site files' },
] as const;

type ManageSiteProps = {
  site: Site; dashboard: Dashboard;
  saved: (site: Site, message: string) => void; deleted: (site: Site) => void; signedOut: () => void;
};

export function ManageSite({ site, dashboard, saved, deleted, signedOut }: ManageSiteProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  return <Dialog open={open} dismissible={!busy} closeOnOutsidePress={false} onOpenChange={(next, details) => {
    if (busy && !next) details.cancel();
    else setOpen(next);
  }}>
    <DialogTrigger className="button secondary"><Settings2 size={16} aria-hidden="true" />Manage</DialogTrigger>
    <DialogContent className="manage-dialog" initialFocus="content">
      <div className="dialog-heading">
        <div><DialogTitle render={<h2 />}>Manage site</DialogTitle><DialogDescription className="site-id">/s/{site.id}/</DialogDescription></div>
        <DialogClose className="icon-button" aria-label="Close management" disabled={busy}><X size={21} aria-hidden="true" /></DialogClose>
      </div>
      <ManagementForms site={site} dashboard={dashboard} busy={busy} setBusy={setBusy} deleted={deleted} signedOut={signedOut}
        saved={(updated, message) => { setOpen(false); saved(updated, message); }} />
    </DialogContent>
  </Dialog>;
}

function ManagementForms({ site, dashboard, busy, setBusy, saved, deleted, signedOut }: ManageSiteProps & {
  busy: boolean; setBusy: (busy: boolean) => void;
}) {
  const keepSite = useRef<HTMLButtonElement>(null);
  const updateLabel = useId();
  const [settings, setSettings] = useState<SiteSettings>({ viewers: site.viewers, publishers: site.publishers, expiresAt: site.expiresAt });
  const [files, setFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<UpdateMode>('add');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const update = modes.find(option => option.id === mode)!;
  const path = `/sites/${site.id}`;

  async function perform(operation: () => Promise<void>, showError = setError) {
    setBusy(true);
    showError('');
    try { await operation(); }
    catch (error) {
      if (error instanceof RequestError && error.status === 401) signedOut();
      else showError(errorMessage(error));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  function updateFiles(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void perform(async () => {
      const problem = uploadError(files, mode);
      if (problem) return setError(problem);
      const form = new FormData();
      form.set('mode', mode);
      for (const file of files) form.append('files', file);
      setProgress(0);
      saved(await upload(`${path}/files`, form, setProgress), `Updated ${site.id}. Its URL is unchanged.`);
    });
  }

  return <Tabs defaultValue="settings" onValueChange={() => { setError(''); setRemoving(null); }}>
    <TabsList className="dialog-nav" aria-label="Management sections">
      <TabsTab value="settings" disabled={busy}><Settings2 size={16} aria-hidden="true" />Settings</TabsTab>
      <TabsTab value="security" disabled={busy}><ShieldCheck size={16} aria-hidden="true" />Security</TabsTab>
      <TabsTab value="files" disabled={busy}><FolderOpen size={16} aria-hidden="true" />Files</TabsTab>
      <TabsTab value="accounts" disabled={busy}><Users size={16} aria-hidden="true" />Accounts</TabsTab>
      {dashboard.publishingEnabled && <TabsTab value="tokens" disabled={busy}>Tokens</TabsTab>}
    </TabsList>
    {dashboard.publishingEnabled && <TabsPanel className="dialog-body" value="tokens">
      <DeploymentTokens site={site} busy={busy} perform={perform} />
      {error && <p className="error" role="alert">{error}</p>}
    </TabsPanel>}
    <TabsPanel className="dialog-body" value="settings" keepMounted>
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        void perform(async () => {
          const nextSettings = settingsFromForm(form, settings);
          saved(await api(path, siteSchema, 'PATCH', nextSettings), `Saved settings for ${site.id}.`);
        });
      }}>
        <AccessFields dashboard={dashboard} value={settings} onChange={setSettings} busy={busy} siteAccounts={site.siteAccounts} />
        {!dashboard.mcpEnabled && dashboard.publishers.length > 0 && <fieldset disabled={busy} className="choices publishers">
          <legend className="field-label">CLI publishers</legend>
          {dashboard.publishers.map(name => <CheckField key={name} checked={settings.publishers.includes(name)}
            onCheckedChange={checked => setSettings({ ...settings, publishers: checked
              ? [...settings.publishers, name] : settings.publishers.filter(item => item !== name) })}>{name}</CheckField>)}
        </fieldset>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions split">
          <AlertDialog dismissible={!busy} onOpenChange={() => setDeleteError('')}>
            <AlertDialogTrigger className="button quiet danger-text" disabled={busy}><Trash2 size={16} aria-hidden="true" />Delete site</AlertDialogTrigger>
            <AlertDialogContent className="manage-dialog" initialFocus={() => keepSite.current}>
              <div className="dialog-heading"><AlertDialogTitle render={<h2 />}>Delete site?</AlertDialogTitle></div>
              <div className="dialog-body">
                <AlertDialogDescription className="delete-description">The shared URL will stop working and all files for <strong>{site.id}</strong> will be permanently deleted.</AlertDialogDescription>
                {deleteError && <p className="error" role="alert">{deleteError}</p>}
                <div className="actions right">
                  <AlertDialogClose className="button secondary" ref={keepSite} disabled={busy}>Keep site</AlertDialogClose>
                  <Button className="button danger" disabled={busy} data-agent-confirm={`Permanently delete ${site.id} and all of its files.`}
                    onClick={() => perform(async () => { await api(path, emptyResponseSchema, 'DELETE'); deleted(site); }, setDeleteError)}>
                    {busy ? 'Deleting…' : 'Delete permanently'}
                  </Button>
                </div>
              </div>
            </AlertDialogContent>
          </AlertDialog>
          <Button type="submit" className="button primary" disabled={busy}
            data-agent-confirm={settings.viewers === 'public' && site.viewers !== 'public' ? `Make all files on ${site.id} public.` : undefined}>
            {busy ? 'Saving…' : 'Save settings'}
          </Button>
        </div>
      </form>
    </TabsPanel>
    <TabsPanel className="dialog-body" value="security" keepMounted>
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        void perform(async () => {
          const security = securityFromForm(form);
          saved(await api(`${path}/security`, siteSchema, 'PATCH', security), `Saved security for ${site.id}.`);
        });
      }}>
        <SecurityFields value={site.security} busy={busy} />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions right"><Button type="submit" className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save security'}</Button></div>
      </form>
    </TabsPanel>
    <TabsPanel className="dialog-body" value="files" keepMounted>
      <form onSubmit={updateFiles}>
        <div className="update-options">
          <p className="field-label" id={updateLabel}>Update method</p>
          <RadioGroup aria-labelledby={updateLabel} value={mode} disabled={busy}
            onValueChange={next => { if (next) { setMode(next); setError(''); } }}>
            {modes.map(option => <label key={option.id} className="update-option">
              <Radio value={option.id}><RadioIndicator /></Radio>
              <span><strong>{option.label}</strong><span>{option.help}</span></span>
            </label>)}
          </RadioGroup>
        </div>
        <FilePicker files={files} busy={busy} onChange={next => { setFiles(next); setError(''); }} compact />
        <UploadProgress value={progress} applying="Updating site…" />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions right"><Button type="submit" className={`button ${mode === 'replace' ? 'danger' : 'primary'}`} disabled={busy}
          data-agent-confirm={mode === 'replace' ? `Replace all published files for ${site.id}.` : undefined}>{busy ? 'Updating…' : update.submit}</Button></div>
      </form>
    </TabsPanel>
    <TabsPanel className="dialog-body" value="accounts">
      <h3 className="field-label">Site viewer accounts</h3>
      <p className="field-help">{site.viewers === 'public'
        ? 'This site is public. To require sign-in, change Viewer access in Settings.'
        : 'These accounts can only view this site. Workspace viewers selected in Settings also have access.'}</p>
      {site.siteAccounts.length > 0 && <ul className="site-accounts" aria-label="Site viewer accounts">
        {site.siteAccounts.map(name => <li key={name}>
          <strong>{name}</strong>
          {removing === name ? <>
            <Button className="button quiet" disabled={busy} onClick={() => setRemoving(null)}>Cancel</Button>
            <Button className="button danger" disabled={busy} data-agent-confirm={`Remove ${name} from ${site.id}.`}
              onClick={() => perform(async () => {
                saved(await api(`${path}/accounts/${encodeURIComponent(name)}`, siteSchema, 'DELETE'), `Removed ${name} from ${site.id}.`);
              })}>Confirm removal</Button>
          </> : <Button className="button quiet danger-text" disabled={busy} aria-label={`Remove ${name}`}
            onClick={() => { setError(''); setRemoving(name); }}>Remove</Button>}
        </li>)}
      </ul>}
      <form className="new-account" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const username = form.get('username');
        void perform(async () => {
          const updated = await api(`${path}/accounts`, siteSchema, 'POST', { username, password: form.get('password') });
          saved(updated, `Created a viewer account for ${site.id}.`);
        });
      }}>
        <Field name="username" disabled={busy}>
          <FieldLabel className="field-label">Viewer username</FieldLabel>
          <Input autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={64} required />
        </Field>
        <Field name="password" disabled={busy}>
          <FieldLabel className="field-label">Viewer password</FieldLabel>
          <Input type="password" autoComplete="new-password" minLength={12} required />
          <FieldDescription className="field-help">Use at least 12 characters, up to 72 UTF-8 bytes. Save the password now. You can’t view it later.</FieldDescription>
        </Field>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions right">
          <Button type="submit" className="button primary" disabled={busy || removing !== null}
            data-agent-confirm={`Create a viewer account for ${site.id}.`}>{busy && !removing ? 'Creating…' : 'Create account'}</Button>
        </div>
      </form>
    </TabsPanel>
  </Tabs>;
}
