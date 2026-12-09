import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth';
import { limitToLast, orderByChild, push, ref, runTransaction, type Database } from 'firebase/database';
import type { connect } from './firebase';
import { useClock, useLive } from './live';
import { Settings, UserManagement } from './Management';
import { commandTimeout, device, heartbeatTimeout, percent, timestamp,
  type Ack, type Action, type Command, type Config, type Log, type Reading, type Role, type Status } from './model';

type Connection = ReturnType<typeof connect>;
const nav = [
  ['dashboard', 'Dashboard'], ['control', 'Gate Control'], ['water', 'Water Monitoring'],
  ['events', 'Event Logs'], ['settings', 'Settings'], ['users', 'User Management'],
] as const;
const historyQuery = [orderByChild('timestamp'), limitToLast(120)];
const eventsQuery = [orderByChild('timestamp'), limitToLast(100)];

function Login({ connection }: { connection: Connection }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await signInWithEmailAndPassword(connection.auth, String(form.get('email')).trim(), String(form.get('password')));
    } catch (cause) {
      const code = (cause as { code?: string }).code;
      setError(code === 'auth/network-request-failed' ? 'Firebase Authentication is unreachable.'
        : code === 'auth/too-many-requests' ? 'Too many attempts. Try again later.'
        : 'Sign-in failed. Check your email and password or contact your administrator.');
    } finally { setBusy(false); }
  }
  return <main className="login"><section className="panel">
    <Brand /><h1>Operator sign-in</h1>
    {connection.emulator && <p>Local emulator</p>}
    <form onSubmit={login}><label>Email<input name="email" type="email" autoComplete="username" required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      {error && <p role="alert" className="warning">{error}</p>}
    </form>
  </section></main>;
}

function Brand() {
  return <div className="brand"><span className="mark" aria-hidden="true">≋</span><strong>FloodGate 01</strong></div>;
}

export function App({ connection }: { connection: Connection }) {
  const [user, setUser] = useState<User | null>();
  const [theme, setTheme] = useState(() => localStorage.getItem('floodgate-theme') === 'light' ? 'light' : 'dark');
  useEffect(() => onAuthStateChanged(connection.auth, setUser), [connection]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('floodgate-theme', theme);
  }, [theme]);
  const record = useLive<{ role: Role }>(connection.db, user ? 'userRoles/' + user.uid : null);
  const role = record?.value?.role;
  const [signOutError, setSignOutError] = useState('');
  const logout = () => {
    setSignOutError('');
    void signOut(connection.auth).catch(() => setSignOutError('Sign-out failed. Please try again.'));
  };
  if (user === undefined) return <main className="login"><p role="status">Checking sign-in…</p></main>;
  if (!user) return <Login connection={connection} />;
  if (!role) return <main className="login"><section className="panel">
    <Brand /><h1>{record ? 'Dashboard access' : 'Checking permissions…'}</h1>
    {record && <p role="alert">{record.error ?? 'An administrator must grant this account a dashboard role.'}</p>}
    <button onClick={logout}>Sign out</button>{signOutError && <p role="alert">{signOutError}</p>}
  </section></main>;
  return <Console key={user.uid} db={connection.db} user={user} role={role} theme={theme}
    emulator={connection.emulator} toggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
    logout={logout} signOutError={signOutError} />;
}

function Console({ db, user, role, theme, toggleTheme, logout, emulator, signOutError }: {
  db: Database; user: User; role: Role; theme: string; toggleTheme: () => void;
  logout: () => void; emulator: boolean; signOutError: string;
}) {
  const [route, setRoute] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const change = () => setRoute(location.hash.slice(1));
    addEventListener('hashchange', change);
    return () => removeEventListener('hashchange', change);
  }, []);
  const page = nav.find(([id]) => id === route) ?? nav[0];
  const connected = useLive<boolean>(db, '.info/connected');
  const offset = useLive<number>(db, '.info/serverTimeOffset')?.value ?? 0;
  const now = useClock(offset);
  const statusData = useLive<Status>(db, device + '/status');
  const status = statusData?.value;
  const reading = useLive<Reading>(db, device + '/telemetry/latest');
  const config = useLive<Config>(db, device + '/config');
  const online = Boolean(connected?.value && status?.online && status.wifiConnected && now - status.lastSeen < heartbeatTimeout);
  const connectionLabel = !connected ? 'Connecting' : !connected.value ? 'Firebase offline'
    : !statusData ? 'Loading device' : online ? 'Device online' : 'Device offline';

  return <div className="shell">
    <a className="skip" href="#content" onClick={event => { event.preventDefault(); document.getElementById('content')?.focus(); }}>Skip to content</a>
    <aside><Brand /><nav aria-label="Dashboard pages">{nav.filter(([id]) => id !== 'users' || role === 'admin')
      .map(([id, label]) => <a key={id} href={'#' + id} aria-current={page[0] === id ? 'page' : undefined}>{label}</a>)}</nav>
      <div className="account"><span>{user.email}</span><strong>{role}</strong><button className="secondary" onClick={logout}>Sign out</button>
        {signOutError && <p role="alert">{signOutError}</p>}</div>
    </aside>
    <main id="content" tabIndex={-1}>
      <header className="top"><div><p className="device-id">{emulator ? 'Local simulator' : 'floodgate_01'}</p><h1>{page[1]}</h1></div>
        <div className="actions"><span role="status" className={'indicator ' + (online ? 'good' : 'muted')}>{connectionLabel}</span>
          <button className="secondary" onClick={toggleTheme}>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</button></div>
      </header>
      {[statusData?.error, reading?.error, config?.error, connected?.error].filter(Boolean).map((error, index) =>
        <p role="alert" className="warning" key={index}>{error}</p>)}
      {page[0] === 'dashboard' && <>
        <div className="metrics">
          <Metric label="Reported gate position" value={status?.gatePosition ?? '—'} note="Servo position reported by firmware" />
          <Metric label="Operating mode" value={status?.controlMode ?? '—'} />
          <Metric label="Water level" value={status || reading?.value ? percent(reading?.value?.percentage ?? status?.waterLevelPercent) : '—'}
            note={'Raw ADC: ' + (reading?.value?.raw ?? status?.waterLevelRaw ?? '—')} />
          <Metric label="Detection" value={status?.sensorFault ? 'Sensor fault' : status ? (status.waterDetected ? 'Water detected' : 'Clear') : '—'} />
        </div>
        <section className="panel"><h2>Device communication</h2><dl className="facts">
          <div><dt>Last heartbeat</dt><dd>{timestamp(status?.lastSeen)}</dd></div>
          <div><dt>Latest telemetry</dt><dd>{timestamp(reading?.value?.timestamp)}</dd></div>
          <div><dt>Telemetry freshness</dt><dd>{!reading?.value ? 'Unavailable' : online && now - reading.value.timestamp < heartbeatTimeout ? 'Live' : 'Stale'}</dd></div>
        </dl></section>
      </>}
      <div hidden={page[0] !== 'control'}>
        <GateControl db={db} uid={user.uid} canControl={role !== 'viewer'} status={status} online={online} now={now} offset={offset} />
      </div>
      {page[0] === 'water' && <Water db={db} status={status} config={config?.value} reading={reading?.value} now={now} online={online} />}
      {page[0] === 'events' && <Events db={db} />}
      {page[0] === 'settings' && <Settings db={db} config={config?.error ? undefined : config?.value} admin={role === 'admin'} connected={Boolean(connected?.value)} />}
      {page[0] === 'users' && (role === 'admin' ? <UserManagement db={db} uid={user.uid} connected={Boolean(connected?.value)} /> : <p role="alert">Administrator access required.</p>)}
    </main>
  </div>;
}

function Metric({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return <article className="panel metric"><h2>{label}</h2><strong>{value}</strong>{note && <p>{note}</p>}</article>;
}

function GateControl({ db, uid, canControl, status, online, now, offset }: {
  db: Database; uid: string; canControl: boolean; status?: Status | null; online: boolean; now: number; offset: number;
}) {
  const pendingData = useLive<Command>(db, device + '/commands/pending');
  const pending = pendingData?.value;
  const ackData = useLive<Ack>(db, pending ? device + '/commands/acknowledgements/' + pending.commandId : null);
  const ack = ackData?.value;
  const [requested, setRequested] = useState<{ id: string; action: Action }>();
  const ownAck = useLive<Ack>(db, requested ? device + '/commands/acknowledgements/' + requested.id : null);
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);
  const submission = useRef(false);
  const busy = Boolean(pending && !ack && now - pending.timestamp < commandTimeout);
  const enabled = Boolean(canControl && online && pendingData && !pendingData.error && (!pending || (ackData && !ackData.error)) && !busy && !sending);

  async function send(action: Action) {
    if (!enabled || submission.current) return;
    const label = action === 'AUTO' ? 'Return the device to automatic control?' : 'Send a manual ' + action + ' command?';
    if (!window.confirm(label)) return;
    submission.current = true;
    setSending(true);
    setNotice('');
    const commandPath = ref(db, device + '/commands/pending');
    const id = push(ref(db, device + '/commands/acknowledgements')).key!;
    const issuedAt = Math.round(Date.now() + offset - 500);
    const observedAckId = ack && pending?.commandId;
    try {
      const transaction = await runTransaction(commandPath, (current: Command | null) => {
        const currentTime = Date.now() + offset;
        if (!status || currentTime - status.lastSeen >= heartbeatTimeout || currentTime - issuedAt > 4500) return;
        if (current && current.commandId !== observedAckId && currentTime - current.timestamp < commandTimeout) return;
        return { commandId: id, action, timestamp: issuedAt, issuedBy: uid };
      }, { applyLocally: false });
      if (transaction.committed) {
        setRequested({ id, action });
        setNotice('Command submitted. Check its acknowledgement below.');
      } else setNotice('The queue changed or the device heartbeat expired. Check device status before retrying.');
    } catch (error) { setNotice('Submission could not be confirmed. Check the queue. ' + (error as Error).message); }
    finally { setSending(false); submission.current = false; }
  }

  return <section className="panel"><h2>Gate commands</h2>
    <dl className="facts">
      <div><dt>Reported gate position</dt><dd>{status?.gatePosition ?? 'Unavailable'}</dd></div>
      <div><dt>Operating mode</dt><dd>{status?.controlMode ?? 'Unavailable'}</dd></div>
      <div><dt>Requested action</dt><dd>{pending?.action ?? 'None'}</dd></div>
      <div><dt>Acknowledgement</dt><dd>{!pendingData ? 'Loading queue…' : !pending ? 'No command'
        : ack ? ack.result + (ack.detail ? ' · ' + ack.detail : '') : ackData?.error ? 'Unavailable'
          : busy ? 'Awaiting device' : 'Timed out · outcome unknown'}</dd></div>
    </dl>
    <div className="actions">{(['OPEN', 'CLOSE', 'AUTO'] as const).map(action => <button key={action}
      disabled={!enabled} onClick={() => void send(action)}>{action}</button>)}</div>
    {!canControl && <p>Viewer access. An operator or administrator can issue commands.</p>}
    {canControl && !online && <p>Commands require a fresh device heartbeat and an active Firebase connection.</p>}
    {(pendingData?.error || ackData?.error || ownAck?.error) && <p role="alert">{pendingData?.error ?? ackData?.error ?? ownAck?.error}</p>}
    <div role="status">{notice && <p>{notice}</p>}
      {requested && <p>Latest submission {requested.action} · {ownAck?.value?.result ??
        (pending?.commandId !== requested.id || !busy ? 'Outcome unknown' : 'Awaiting acknowledgement')}</p>}</div>
  </section>;
}

function Water({ db, status, config, reading, online, now }: {
  db: Database; status?: Status | null; config?: Config | null; reading?: Reading | null; online: boolean; now: number;
}) {
  const history = useLive<Record<string, Reading>>(db, device + '/telemetry/history', historyQuery);
  const [unit, setUnit] = useState<'raw' | 'percentage'>('raw');
  const rows = Object.values(history?.value ?? {}).sort((a, b) => a.timestamp - b.timestamp);
  const maximum = unit === 'raw' ? 4095 : 100;
  const values = rows.map(row => row[unit]);
  const [first, last] = [rows[0]?.timestamp, rows.at(-1)?.timestamp];
  const duration = (last ?? 0) - (first ?? 0);
  const elapsed = status?.confirmingSince ? Math.max(0, now - status.confirmingSince) : 0;
  const confirmation = !online || !status ? 'Unavailable' : status.sensorFault ? 'Sensor fault'
    : status.controlMode === 'MANUAL' ? 'Manual override' : !status.waterDetected ? 'Waiting for detection'
      : !status.confirmingSince ? 'Detection active' : elapsed >= (config?.confirmationMs ?? 5000) ? 'Confirmation window elapsed'
        : (elapsed / 1000).toFixed(1) + ' / ' + ((config?.confirmationMs ?? 5000) / 1000) + ' s';

  return <>
    <div className="metrics">
      <Metric label="Current ADC" value={reading?.raw ?? status?.waterLevelRaw ?? '—'} note={timestamp(reading?.timestamp)} />
      <Metric label="Water level" value={percent(reading?.percentage ?? status?.waterLevelPercent)} />
      <Metric label="Configured threshold" value={config ? config.thresholdRaw + ' ADC' : 'Unset'} />
      <Metric label="Continuous confirmation" value={confirmation} />
    </div>
    <section className="panel chart">
      <div className="section-head"><h2>Water-level history</h2><label>Units<select value={unit} onChange={event => setUnit(event.target.value as typeof unit)}>
        <option value="raw">Raw ADC</option><option value="percentage">Percent</option>
      </select></label></div>
      {history?.error ? <p role="alert">{history.error}</p> : !history ? <p>Loading history…</p>
        : !values.some(value => value !== undefined) ? <p>No {unit === 'raw' ? 'raw' : 'calibrated'} samples available.</p>
          : <>
            <div className="plot" role="img" aria-label={'Water history from ' + timestamp(first) + ' to ' + timestamp(last) + '; sample values are available below.'}>
              <span className="axis-max">{maximum}</span><span className="axis-min">0</span>
              {rows.map((row, index) => values[index] === undefined ? null : <span className="point" key={index}
                title={timestamp(row.timestamp) + ' · ' + values[index]}
                style={{ left: (duration ? 100 * (row.timestamp - first) / duration : 50) + '%',
                  bottom: 100 * values[index]! / maximum + '%' }} />)}
            </div>
            <div className="axis-dates"><span>{timestamp(first)}</span><span>{timestamp(last)}</span></div>
            <details><summary>View sample values</summary><ul className="records">{[...rows].reverse().map((row, index) =>
              <li key={index}><time>{timestamp(row.timestamp)}</time><strong>{unit === 'raw' ? row.raw : percent(row.percentage)}</strong></li>)}</ul></details>
          </>}
    </section>
  </>;
}

function Events({ db }: { db: Database }) {
  const events = useLive<Record<string, Log>>(db, device + '/events', eventsQuery);
  const rows = Object.entries(events?.value ?? {}).sort(([, a], [, b]) => b.timestamp - a.timestamp);
  return <section className="panel"><h2>Recent events</h2>
    {events?.error ? <p role="alert">{events.error}</p> : !events ? <p>Loading events…</p>
      : !rows.length ? <p>No events reported.</p> : <ul className="records">{rows.map(([id, event]) => <li key={id}>
        <div><strong>{event.type.replaceAll('_', ' ')}</strong><p>{event.message}</p></div><time>{timestamp(event.timestamp)}</time>
      </li>)}</ul>}
  </section>;
}
