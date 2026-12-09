import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

const authUrl = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:';
const database = 'http://127.0.0.1:9000';
const device = 'devices/floodgate_01';
const password = 'FloodGate-local-only-01';
const config = {
  thresholdRaw: 1900, hysteresisRaw: 120, confirmationMs: 5000,
  openAngle: 90, closedAngle: 0, buzzerEnabled: true, buzzerMs: 400,
};

async function json(url, method = 'GET', body, headers) {
  const response = await fetch(url, {
    method, headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(result.error ?? result));
  return result;
}
async function account(name) {
  const body = { email: name + '@floodgate.test', password, returnSecureToken: true };
  try { return await json(authUrl + 'signUp?key=local-demo-key', 'POST', body); }
  catch (error) {
    if (!error.message.includes('EMAIL_EXISTS')) throw error;
    return json(authUrl + 'signInWithPassword?key=local-demo-key', 'POST', body);
  }
}
function db(path, method, body, token = 'owner') {
  const url = new URL(database + '/' + path + '.json');
  url.searchParams.set('ns', 'demo-floodgate-default-rtdb');
  return json(url, method, body, token === 'owner' ? { Authorization: 'Bearer owner' } : (url.searchParams.set('auth', token), {}));
}

let credentials;
try {
  for (const role of ['admin', 'operator', 'viewer']) {
    const user = await account(role);
    await db('userRoles/' + user.localId, 'PUT', { role });
  }
  credentials = await account('device');
  await db('deviceBindings/floodgate_01', 'PUT', credentials.localId);
  if (!(await db(device + '/config'))) await db(device + '/config', 'PUT', config);
} catch (error) {
  console.error('Start the local Auth and Database emulators first. ' + error.message);
  process.exit(1);
}

console.log('Local accounts are admin, operator and viewer @floodgate.test');
console.log('Local password: ' + password);
console.log('Enter wet, dry, offline, online, fault, healthy or reject. Ctrl+C stops the heartbeat.');

let presence = false;
let sensorFault = false;
let connected = true;
let reject = false;
let position = 'CLOSED';
let mode = 'AUTO';
let confirmingSince = 0;
let activated = false;
let lastHistory = 0;
let lastCommandId;
let tokenRenewed = Date.now();
const keys = new Set();
const input = createInterface({ input: process.stdin, terminal: false });
input.on('line', line => {
  switch (line.trim()) {
    case 'wet': presence = true; break;
    case 'dry': presence = false; break;
    case 'fault': sensorFault = true; break;
    case 'healthy': sensorFault = false; break;
    case 'offline': connected = false; break;
    case 'online': connected = true; break;
    case 'reject': reject = true; break;
    default: console.log('Enter wet, dry, offline, online, fault, healthy or reject.');
  }
});
const write = (path, data, method = 'PUT') => db(device + '/' + path, method, data, credentials.idToken);
const read = path => db(device + '/' + path, 'GET', undefined, credentials.idToken);
const log = (type, message) => write('events', { type, message, timestamp: { '.sv': 'timestamp' } }, 'POST');
let wasOffline = false;

async function tick() {
  if (!connected) { wasOffline = true; return; }
  if (Date.now() - tokenRenewed > 45 * 60_000) {
    credentials = await account('device');
    tokenRenewed = Date.now();
  }
  if (wasOffline) { await log('DEVICE_DISCONNECTED', 'Simulator heartbeat resumed.'); wasOffline = false; }
  const currentConfig = (await read('config')) ?? config;
  const time = Date.now();
  if (!presence || sensorFault || mode === 'MANUAL') { confirmingSince = 0; activated = false; }
  else if (!confirmingSince && !activated) {
    confirmingSince = time;
    await log('WATER_DETECTED', 'Simulated sensor crossed its configured threshold.');
  }
  if (confirmingSince && time - confirmingSince >= currentConfig.confirmationMs) {
    if (position !== 'OPEN') {
      position = 'OPEN';
      await log('AUTO_OPEN', 'Simulated gate opened after continuous detection.');
    }
    confirmingSince = 0;
    activated = true;
  }

  const command = await read('commands/pending');
  let acknowledgement;
  if (command && !keys.has(command.commandId) && time - command.timestamp < 30_000) {
    const existing = await read('commands/acknowledgements/' + command.commandId);
    if (!existing) {
      const result = reject ? 'REJECTED' : 'APPLIED';
      if (reject) {
        reject = false;
        await log('COMMAND_FAILED', 'Simulator rejected ' + command.action);
      } else if (command.action === 'AUTO') {
        mode = 'AUTO'; confirmingSince = 0; activated = false;
        await log('MODE_CHANGED', 'Simulator entered AUTO.');
      } else {
        mode = 'MANUAL'; confirmingSince = 0;
        position = command.action === 'OPEN' ? 'OPEN' : 'CLOSED';
        await log(position === 'OPEN' ? 'MANUAL_OPEN' : 'MANUAL_CLOSE', 'Simulated ' + command.action + ' applied.');
      }
      acknowledgement = {
        action: command.action, result, timestamp: { '.sv': 'timestamp' },
        detail: 'Local simulator',
      };
      lastCommandId = command.commandId;
    }
    keys.add(command.commandId);
  }
  const raw = presence ? 2550 : 415 + Math.round(25 * Math.sin(time / 5000));
  const percentage = presence ? 68 : 0;
  const status = {
    gatePosition: position, controlMode: mode, waterDetected: presence && !sensorFault,
    waterLevelRaw: raw, confirmingSince, sensorFault, online: true, wifiConnected: true,
    lastSeen: { '.sv': 'timestamp' }, ...(lastCommandId ? { lastCommandId } : {}),
    ...(sensorFault ? {} : { waterLevelPercent: percentage }),
  };
  const reading = { raw, timestamp: { '.sv': 'timestamp' }, ...(sensorFault ? {} : { percentage }) };
  if (acknowledgement) {
    await db(device, 'PATCH', {
      status, ['commands/acknowledgements/' + lastCommandId]: acknowledgement,
    }, credentials.idToken);
  } else { await write('status', status); }
  await write('telemetry/latest', reading);
  if (time - lastHistory >= 10_000) {
    await write('telemetry/history', reading, 'POST');
    lastHistory = time;
  }
}
async function run() {
  try { await tick(); }
  catch (error) { console.error('Simulator: ' + error.message); }
  setTimeout(run, 1000);
}
input.on('SIGINT', () => process.exit(0));
void run();
