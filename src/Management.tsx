import { useEffect, useState, type FormEvent } from 'react';
import { ref, set, remove, type Database } from 'firebase/database';
import { useLive } from './live';
import { device, numberSettings, type Config, type Role } from './model';

export function Settings({ db, config, admin, connected }: {
  db: Database; config: Config | null | undefined; admin: boolean; connected: boolean;
}) {
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const values = draft ?? Object.fromEntries(numberSettings.map(([key]) => [key, String(config?.[key] ?? '')]));
  async function save(event: FormEvent) {
    event.preventDefault();
    const next = Object.fromEntries(numberSettings.map(([key]) => [key, Number(values[key])]));
    if (next.openAngle === next.closedAngle) {
      setNotice('Open and closed angles must differ.');
      return;
    }
    setSaving(true);
    setNotice('');
    try {
      await set(ref(db, device + '/config'), { ...next, buzzerEnabled: draft ? enabled : config?.buzzerEnabled ?? true });
      setDraft(null);
      setNotice('Configuration saved to Firebase. Verify the applied settings on the ESP32.');
    } catch (error) { setNotice((error as Error).message); }
    finally { setSaving(false); }
  }
  return <section className="panel"><h2>Device configuration</h2>
    {config === null && <p>No settings have been saved. Enter a threshold from bench calibration.</p>}
    {draft && <p>Editing a local draft. Reset the draft to reload the latest database settings.</p>}
    <form onSubmit={save}>
      <fieldset disabled={!admin || !connected || config === undefined || saving}>
        <div className="form-grid">{numberSettings.map(([key, label, min, max]) => <label key={key}>{label}
          <input required type="number" min={min} max={max} step="1" value={values[key]}
            onChange={event => { if (!draft) setEnabled(config?.buzzerEnabled ?? true); setDraft({ ...values, [key]: event.target.value }); }} />
        </label>)}</div>
        <label className="checkbox"><input type="checkbox" checked={draft ? enabled : config?.buzzerEnabled ?? true}
          onChange={event => { setDraft(values); setEnabled(event.target.checked); }} /> Enable buzzer</label>
        <div className="actions"><button type="submit">{saving ? 'Saving…' : 'Save settings'}</button>
          {draft && <button type="button" className="secondary" onClick={() => { setDraft(null); setNotice(''); }}>Reset draft</button>}</div>
      </fieldset>
    </form><p role="status">{notice}</p>
  </section>;
}

export function UserManagement({ db, uid, connected }: { db: Database; uid: string; connected: boolean }) {
  const roles = useLive<Record<string, { role: Role }>>(db, 'userRoles');
  const [target, setTarget] = useState('');
  const [role, setRole] = useState<'viewer' | 'operator'>('viewer');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => setNotice(''), [target]);
  async function change(revoke = false) {
    const account = target.trim();
    if (!account || /[.#$\[\]/\x00-\x1f\x7f]/.test(account) || account === uid) {
      setNotice('Enter another user’s valid Firebase Authentication UID.');
      return;
    }
    setSaving(true);
    try {
      const record = ref(db, 'userRoles/' + account);
      if (revoke) await remove(record);
      else await set(record, { role });
      setNotice(revoke ? 'Dashboard access revoked.' : 'Role saved.');
    } catch (error) { setNotice((error as Error).message); }
    finally { setSaving(false); }
  }
  return <section className="panel"><h2>Authorized users</h2>
    <p>Use the UID of an existing Authentication account. Administrators are managed in Firebase Console.</p>
    {roles?.error ? <p role="alert">{roles.error}</p> : !roles ? <p>Loading roles…</p>
      : <ul className="records">{Object.entries(roles.value ?? {}).map(([id, entry]) =>
        <li key={id}><span>{id}{id === uid ? ' (you)' : ''}</span><strong>{entry.role}</strong></li>)}</ul>}
    <form onSubmit={event => { event.preventDefault(); void change(); }}>
      <fieldset disabled={!connected || saving}>
        <div className="form-grid">
          <label>Authentication UID<input required maxLength={128} value={target} onChange={event => setTarget(event.target.value)} /></label>
          <label>Role<select value={role} onChange={event => setRole(event.target.value as typeof role)}>
            <option value="viewer">Viewer</option><option value="operator">Operator</option>
          </select></label>
        </div>
        <div className="actions"><button>Save role</button><button type="button" className="secondary"
          onClick={() => { if (window.confirm('Revoke dashboard access for this UID?')) void change(true); }}>Revoke access</button></div>
      </fieldset>
    </form><p role="status">{notice}</p>
  </section>;
}
