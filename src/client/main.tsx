import '@fontsource-variable/geist';
import '@radix-ui/colors/sand.css';
import '@radix-ui/colors/amber.css';
import '@radix-ui/colors/ruby.css';
import './style.css';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Layers3 } from 'lucide-react';
import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { okSchema } from '../shared/contracts.ts';
import { workspaceSchema, type WorkspaceData as Dashboard, api, errorMessage, RequestError } from './api.ts';
import { Brand } from './brand.tsx';

const Workspace = lazy(() => import('./workspace.tsx'));

function Login({ signedIn }: { signedIn: (dashboard: Dashboard) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const form = new FormData(event.currentTarget);
      await api('/login', okSchema, 'POST', { username: form.get('username'), password: form.get('password') });
      signedIn(await api('/dashboard', workspaceSchema));
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  }

  return <main className="signin">
    <div className="signin-card">
      <div className="signin-decoration" aria-hidden="true"><Layers3 size={80} strokeWidth={.75} /></div>
      <Brand />
      <h1>Sign in</h1>
      <p className="lead">Use your admin account to manage published sites.</p>
      <form onSubmit={event => { void signIn(event); }}>
        <Field name="username" disabled={busy}>
          <FieldLabel className="field-label">Username</FieldLabel>
          <Input autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={64} required />
        </Field>
        <Field name="password" disabled={busy}>
          <FieldLabel className="field-label">Password</FieldLabel>
          <Input type="password" autoComplete="current-password" maxLength={72} required />
        </Field>
        {error && <p className="error" role="alert">{error}</p>}
        <Button type="submit" className="button primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
      </form>
    </div>
  </main>;
}

function App() {
  const [dashboard, setDashboard] = useState<Dashboard | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  function connect() {
    void api('/dashboard', workspaceSchema).then(setDashboard, (error: unknown) => {
      if (error instanceof RequestError && error.status === 401) setDashboard(null);
      else setFailed(true);
    });
  }
  useEffect(connect, []);
  if (failed) return <main className="connection"><Brand /><p role="alert">Could not connect to the workspace.</p><Button className="button primary" onClick={() => { setFailed(false); connect(); }}>Try again</Button></main>;
  const loading = <main className="connection"><Brand /><p role="status">Loading workspace…</p></main>;
  if (dashboard === undefined) return loading;
  if (dashboard === null) return <Login signedIn={setDashboard} />;
  return <Suspense fallback={loading}><Workspace initial={dashboard} signedOut={() => setDashboard(null)} /></Suspense>;
}

createRoot(document.getElementById('root')!).render(<App />);
