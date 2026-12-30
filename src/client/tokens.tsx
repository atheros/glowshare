import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { useEffect, useEffectEvent, useState } from 'react';
import { z } from 'zod';
import { emptyResponseSchema, type Site } from '../shared/contracts.ts';
import { api } from './api.ts';

const tokens = z.array(z.object({
  name: z.string(), id: z.string(), publisher: z.string(), expiresAt: z.string().nullable(), lastUsed: z.string().nullable(),
}));
const created = z.object({ secret: z.string() });
const date = (value: string | null) => value ? new Date(value).toLocaleString() : 'Never';

export function DeploymentTokens({ site, busy, perform }: {
  site: Site; busy: boolean; perform: (operation: () => Promise<void>) => Promise<void>;
}) {
  const path = `/sites/${site.id}/tokens`;
  const [list, setList] = useState<z.infer<typeof tokens>>([]);
  const [secret, setSecret] = useState('');
  const [publisher, setPublisher] = useState(site.publishers[0]);
  async function refresh() { setList(await api(path, tokens)); }
  const load = useEffectEvent(() => perform(refresh));
  useEffect(() => { void load(); }, [path]);
  return <>
    <h3 className="field-label">Deployment tokens</h3>
    <p className="field-help">Each token can replace files on this site using one publisher’s access.</p>
    <ul className="site-accounts">
      {list.map(token => <li key={token.id}>
        <strong>{token.name} · {token.publisher}
          <span className="field-help">Last used {date(token.lastUsed)} · Expires {date(token.expiresAt)}</span>
        </strong>
        <Button className="button quiet danger-text" disabled={busy} data-agent-confirm={`Revoke ${token.name}`}
          onClick={() => perform(async () => {
            await api(`${path}/${token.id}`, emptyResponseSchema, 'DELETE');
            setSecret('');
            await refresh();
          })}>Revoke</Button>
      </li>)}
    </ul>
    {secret && <div data-agent-hidden="" role="status">
      <p>Save this secret now. You can only view it once.</p>
      <code className="site-id">{secret}</code>
    </div>}
    {!site.publishers.length ? <p>Grant a publisher access in Settings first.</p> :
      <form className="new-account" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const expiry = form.get('expiry') as string;
        void perform(async () => {
          const response = await api(path, created, 'POST', {
            name: form.get('name'), publisher, expiresAt: expiry ? new Date(expiry).toISOString() : null,
          });
          setSecret(response.secret);
          await refresh();
        });
      }}>
        <Field name="name" disabled={busy}><FieldLabel className="field-label">Token name</FieldLabel>
          <Input required maxLength={64} placeholder="Preview pipeline" /></Field>
        <Field disabled={busy}><FieldLabel className="field-label">Publisher</FieldLabel>
          <Select value={publisher} onValueChange={value => { if (value) setPublisher(value); }}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{site.publishers.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field name="expiry" disabled={busy}><FieldLabel className="field-label">Expiry (optional)</FieldLabel>
          <Input type="datetime-local" /></Field>
        <div className="actions right"><Button type="submit" className="button primary" disabled={busy}
          data-agent-confirm={`Grant deployment access to ${site.id}`}>Create token</Button></div>
      </form>}
  </>;
}
