import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Textarea } from '@ui-sdk/react/textarea';
import { useId, useState } from 'react';
import type { SiteSecurity } from '../shared/contracts.ts';
import { RequestError } from './api.ts';
import { CheckField } from './fields.tsx';

export function securityFromForm(form: HTMLFormElement): SiteSecurity {
  const fields = new FormData(form);
  const connections = fields.get('connections') ?? '';
  if (typeof connections !== 'string') throw new RequestError('Allowed connections must be text.', 400);
  const javaScriptEvaluation = fields.has('javascript-evaluation');
  return {
    mode: fields.get('security-mode') === 'report-only' ? 'report-only' : 'enforce',
    connections: connections.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
    webAssembly: fields.has('web-assembly') || javaScriptEvaluation,
    javaScriptEvaluation,
    crossOriginIsolation: fields.has('cross-origin-isolation'),
  };
}

export function SecurityFields({ value, busy }: { value: SiteSecurity; busy: boolean }) {
  const id = useId();
  const [mode, setMode] = useState(value.mode);
  const [webAssembly, setWebAssembly] = useState(value.webAssembly);
  const [javaScriptEvaluation, setJavaScriptEvaluation] = useState(value.javaScriptEvaluation);

  return <fieldset className="security-fields" disabled={busy}>
    <legend className="sr-only">Content security</legend>
    <div>
      <span className="field-label" id={`${id}-mode`}>Content policy</span>
      <RadioGroup className="policy-modes" name="security-mode" aria-labelledby={`${id}-mode`} value={mode}
        onValueChange={next => { if (next) setMode(next); }}>
        <label><Radio value="enforce"><RadioIndicator /></Radio>Enforce</label>
        <label><Radio value="report-only"><RadioIndicator /></Radio>Report only</label>
      </RadioGroup>
      <p className="field-help">{mode === 'enforce' ? 'The browser blocks requests outside this policy.' : 'The browser logs violations in its console and continues loading the page.'}</p>
    </div>
    <Field name="connections">
      <FieldLabel className="field-label">Allowed connections</FieldLabel>
      <Textarea rows={3} spellCheck={false} autoCapitalize="none" defaultValue={value.connections.join('\n')}
        placeholder={'wss://tracker.example\nhttps://rooms.example'} />
      <FieldDescription className="field-help">Add one HTTPS or WSS origin per line. Same-origin requests are allowed automatically.</FieldDescription>
    </Field>
    <div className="runtime-options">
      <CheckField name="web-assembly" checked={webAssembly || javaScriptEvaluation}
        disabled={javaScriptEvaluation} onCheckedChange={next => setWebAssembly(next === true)} aria-describedby={`${id}-wasm-help`}>Allow WebAssembly</CheckField>
      <p className="field-help" id={`${id}-wasm-help`}>{javaScriptEvaluation ? 'Included with JavaScript evaluation.' : 'For Godot and other WebAssembly builds.'}</p>
      <CheckField name="javascript-evaluation" checked={javaScriptEvaluation}
        onCheckedChange={next => setJavaScriptEvaluation(next === true)} aria-describedby={`${id}-eval-help`}>Allow JavaScript evaluation</CheckField>
      <p className="field-help" id={`${id}-eval-help`}>Lets trusted builds run JavaScript from strings.</p>
      <CheckField name="cross-origin-isolation" defaultChecked={value.crossOriginIsolation} aria-describedby={`${id}-isolation-help`}>Enable cross-origin isolation</CheckField>
      <p className="field-help" id={`${id}-isolation-help`}>For threaded builds that need SharedArrayBuffer. External assets must support cross-origin loading.</p>
    </div>
  </fieldset>;
}
