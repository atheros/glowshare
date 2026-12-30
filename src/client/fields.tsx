import { Checkbox, CheckboxGroup, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { FileInput, FileInputDropzone, FileInputItem, FileInputItemRemove, FileInputList, FileInputTrigger } from '@ui-sdk/react/file-input';
import { Input } from '@ui-sdk/react/input';
import { Progress, ProgressIndicator, ProgressTrack } from '@ui-sdk/react/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { Check, ChevronDown, CloudUpload, File, FileArchive, X } from 'lucide-react';
import { useState, type ComponentProps, type ReactNode } from 'react';
import type { Dashboard, SiteSettings, UpdateMode } from '../shared/contracts.ts';
import { isZip, uploadSchema } from '../shared/uploads.ts';
import { RequestError } from './api.ts';

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const power = Math.min(Math.floor(Math.log2(bytes) / 10), units.length - 1);
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(bytes / 1024 ** power)} ${units[power]}`;
}

export function uploadError(files: File[], mode: UpdateMode) {
  const parsed = uploadSchema.safeParse({ mode, files: files.map(file => ({ name: file.name, bytes: file.size })) });
  return parsed.success ? '' : parsed.error.issues[0].message;
}

export function FilePicker({ files, onChange, busy = false, compact = false }: {
  files: File[]; onChange: (files: File[]) => void; busy?: boolean; compact?: boolean;
}) {
  return <FileInput className={`file-picker${compact ? ' compact' : ''}`} aria-label="Site files" multiple disabled={busy} value={files}
    onValueChange={(next, details) => {
      if (details.reason === 'picker' || details.reason === 'drop' || details.reason === 'paste') {
        onChange([...details.added]);
      } else {
        onChange(next);
      }
    }}>
    <FileInputDropzone className="dropzone">
      <span className="upload-symbol"><CloudUpload size={25} strokeWidth={1.65} aria-hidden="true" /></span>
      <div className="drop-heading">Drop files here</div>
      <p>One ZIP or individual files, up to 128 MiB.</p>
      <FileInputTrigger className="button secondary">{files.length ? 'Choose different files' : 'Browse files'}</FileInputTrigger>
    </FileInputDropzone>
    {files.length > 0 && <FileInputList className="file-list" aria-label="Selected files" render={<ul />}>
      <FileInputItem render={<li />}>{({ file }) => <>
        {isZip(file.name) ? <FileArchive size={17} aria-hidden="true" /> : <File size={17} aria-hidden="true" />}
        <span className="file-name" title={file.name}>{file.name}</span><span className="muted file-size">{formatBytes(file.size)}</span>
        <FileInputItemRemove className="icon-button"><X size={16} aria-hidden="true" /></FileInputItemRemove>
      </>}</FileInputItem>
    </FileInputList>}
  </FileInput>;
}

function localDate(iso: string | null) {
  if (!iso) return '';
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function settingsFromForm(form: HTMLFormElement, settings: SiteSettings): SiteSettings {
  const expiry = new FormData(form).get('expiry') ?? '';
  if (typeof expiry !== 'string') throw new RequestError('Expiry date and time must be text.', 400);
  if (!expiry) return { ...settings, expiresAt: null };
  if (expiry === localDate(settings.expiresAt)) return settings;
  const date = new Date(expiry);
  return { ...settings, expiresAt: Number.isNaN(date.getTime()) ? expiry : date.toISOString() };
}

export function CheckField({ children, className, ...props }: Omit<ComponentProps<typeof Checkbox>, 'children' | 'className'> & {
  children: ReactNode; className?: string;
}) {
  return <label className={className ? `check ${className}` : 'check'}>
    <Checkbox {...props}><CheckboxIndicator><Check size={13} aria-hidden="true" /></CheckboxIndicator></Checkbox>
    {children}
  </label>;
}

const accessOptions = [
  { value: 'default', label: 'Use workspace defaults' },
  { value: 'custom', label: 'Choose viewers' },
  { value: 'public', label: 'Anyone with the link' },
];

export function AccessFields({ dashboard, value, onChange, busy, siteAccounts = [] }: {
  dashboard: Dashboard; value: SiteSettings; onChange: (value: SiteSettings) => void; busy: boolean; siteAccounts?: string[];
}) {
  const [expiryEnabled, setExpiryEnabled] = useState(!!value.expiresAt);
  const { viewers } = value;
  const access = Array.isArray(viewers) ? 'custom' : viewers ?? 'default';
  return <fieldset className="access-fields" disabled={busy}>
    <legend className="sr-only">Access and expiry</legend>
    <Field>
      <FieldLabel className="field-label">Viewer access</FieldLabel>
      <Select items={accessOptions} value={access} disabled={busy}
        onValueChange={next => onChange({ ...value, viewers: next === 'public' ? 'public' : next === 'custom' ? [...dashboard.defaultViewers] : null })}>
        <SelectTrigger><SelectValue /><ChevronDown size={15} aria-hidden="true" /></SelectTrigger>
        <SelectContent sideOffset={4}>
          {accessOptions.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
      {viewers === null && <FieldDescription className="field-help">{dashboard.defaultViewers.length ? dashboard.defaultViewers.join(', ') : 'No default viewers are configured.'}</FieldDescription>}
      {viewers === 'public' && <FieldDescription className="field-help">Anyone can view this site and all its files without signing in.</FieldDescription>}
    </Field>
    {Array.isArray(viewers) && <CheckboxGroup className="choices" aria-label="Allowed viewers" value={viewers}
      onValueChange={next => onChange({ ...value, viewers: next })}>
        {dashboard.viewers.map(name => <CheckField key={name} value={name}>{name}</CheckField>)}
        {!siteAccounts.length && !viewers.some(name => dashboard.viewers.includes(name)) && <p className="field-help">Nobody can open this site until you grant viewer access.</p>}
      </CheckboxGroup>}
    {viewers !== 'public' && siteAccounts.length > 0 && <p className="field-help">Site viewers include {siteAccounts.join(', ')}. Manage them in Accounts.</p>}

    <CheckField className="expiry-toggle" checked={expiryEnabled} onCheckedChange={next => {
      setExpiryEnabled(next === true);
      if (next === false) onChange({ ...value, expiresAt: null });
    }}>Set expiry</CheckField>
    {expiryEnabled && <Field className="expiry-input" name="expiry">
      <FieldLabel className="sr-only">Expiry date and time</FieldLabel>
      <Input type="datetime-local" required defaultValue={localDate(value.expiresAt)} />
      <FieldDescription className="field-help">Files are deleted after the expiry time in your local time zone.</FieldDescription>
    </Field>}

    {dashboard.mcpEnabled && <Collapsible className="publishers" defaultOpen={value.publishers.length > 0} disabled={busy}>
      <CollapsibleTrigger><ChevronDown size={14} aria-hidden="true" />MCP publisher access{value.publishers.length > 0 && <span className="selection-count" aria-hidden="true">{value.publishers.length}</span>}</CollapsibleTrigger>
      <CollapsiblePanel>
        <CheckboxGroup className="choices" aria-label="Allowed MCP publishers" value={value.publishers}
          onValueChange={next => onChange({ ...value, publishers: next })}>
          {dashboard.publishers.length > 0 ? <p className="field-help">Selected publishers can update this site through MCP.</p> : <p className="field-help">Configure publisher accounts in the server auth file.</p>}
          {dashboard.publishers.map(name => <CheckField key={name} value={name}>{name}</CheckField>)}
        </CheckboxGroup>
      </CollapsiblePanel>
    </Collapsible>}
  </fieldset>;
}

export function UploadProgress({ value, applying }: { value: number | null; applying: string }) {
  if (value === null) return null;
  return <div className="upload-progress" role="status">
    <Progress aria-label="Upload progress" value={value}><ProgressTrack><ProgressIndicator /></ProgressTrack></Progress>
    <span>{value < 100 ? `Uploading ${value}%` : applying}</span>
  </div>;
}
