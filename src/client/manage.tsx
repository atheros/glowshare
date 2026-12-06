import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger } from '@ui-sdk/react/alert-dialog';
import { Button } from '@ui-sdk/react/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@ui-sdk/react/dialog';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import { FolderOpen, Settings2, ShieldCheck, Trash2, X } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { emptyResponseSchema, siteSchema, type Dashboard, type Site, type SiteSettings, type UpdateMode } from '../shared/contracts.ts';
import { api, errorMessage, RequestError, upload } from './api.ts';
import { AccessFields, FilePicker, settingsFromForm, uploadError, UploadProgress } from './fields.tsx';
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

  return <Tabs defaultValue="settings" onValueChange={() => setError('')}>
    <TabsList className="dialog-nav" aria-label="Management sections">
      <TabsTab value="settings" disabled={busy}><Settings2 size={16} aria-hidden="true" />Settings</TabsTab>
      <TabsTab value="security" disabled={busy}><ShieldCheck size={16} aria-hidden="true" />Security</TabsTab>
      <TabsTab value="files" disabled={busy}><FolderOpen size={16} aria-hidden="true" />Files</TabsTab>
    </TabsList>
    <TabsPanel className="dialog-body" value="settings" keepMounted>
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        void perform(async () => {
          const nextSettings = settingsFromForm(form, settings);
          saved(await api(path, siteSchema, 'PATCH', nextSettings), `Saved settings for ${site.id}.`);
        });
      }}>
        <AccessFields dashboard={dashboard} value={settings} onChange={setSettings} busy={busy} />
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
          <Button type="submit" className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</Button>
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
  </Tabs>;
}
