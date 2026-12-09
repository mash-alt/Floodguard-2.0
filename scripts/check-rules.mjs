import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const project = 'demo-floodgate-rules';
const authHost = 'http://127.0.0.1:9099';
const dbHost = 'http://127.0.0.1:9000';
const devicePath = 'devices/floodgate_01';
const clock = { '.sv': 'timestamp' };

async function request(url, method, body, headers) {
  const response = await fetch(url, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers },
    signal: AbortSignal.timeout(5000),
  });
  return { status: response.status, value: await response.json() };
}

async function account(role) {
  const suffix = Date.now() + '-' + Math.random().toString(36).slice(2);
  const result = await request(authHost + '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=local-demo-key',
    'POST', { email: role + '-' + suffix + '@floodgate.test', password: 'rules-local-test', returnSecureToken: true });
  assert.equal(result.status, 200);
  return result.value;
}

function database(path, method = 'GET', body, token, namespace = project) {
  const url = new URL(dbHost + '/' + path + '.json');
  url.searchParams.set('ns', namespace);
  if (token && token !== 'owner') url.searchParams.set('auth', token);
  return request(url, method, body, token === 'owner' ? { Authorization: 'Bearer owner' } : {});
}

async function check(label, operation, allowed) {
  const { status, value } = await operation;
  assert.equal(status === 200, allowed, label + ' returned ' + status + ' ' + JSON.stringify(value));
  if (!allowed) assert.ok([400, 401, 403].includes(status), label + ' returned an unexpected error: ' + status);
  console.log('PASS ' + label);
  return value;
}

// Use a separate loopback namespace so checks can reset their own state independently.
const rules = JSON.parse(await readFile(new URL('../database.rules.json', import.meta.url), 'utf8'));
await check('install rules in test namespace', database('.settings/rules', 'PUT', rules, 'owner'), true);
const [admin, operator, viewer, device, outsider] = await Promise.all(['admin', 'operator', 'viewer', 'device', 'outsider'].map(account));
await check('seed roles and binding', database('', 'PUT', {
  deviceBindings: { floodgate_01: device.localId },
  userRoles: {
    [admin.localId]: { role: 'admin' },
    [operator.localId]: { role: 'operator' },
    [viewer.localId]: { role: 'viewer' },
  },
}, 'owner'), true);

const at = (suffix, method, body, user) => database(devicePath + '/' + suffix, method, body, user?.idToken);
const status = {
  gatePosition: 'CLOSED', controlMode: 'AUTO', waterDetected: false, waterLevelRaw: 400,
  confirmingSince: 0, sensorFault: false, wifiConnected: true, online: true, lastSeen: clock,
};
const command = {
  commandId: '-RpTestCommand000001', action: 'OPEN', issuedBy: operator.localId, timestamp: clock,
};
const next = { ...command, commandId: '-RpTestCommand000002', action: 'CLOSE' };
const ack = { action: 'OPEN', result: 'APPLIED', timestamp: clock };

await check('unauthenticated read denied', at('status'), false);
await check('unassigned user read denied', at('status', 'GET', undefined, outsider), false);
await check('device writes status', at('status', 'PUT', status, device), true);
await check('viewer reads status', at('status', 'GET', undefined, viewer), true);
await check('viewer cannot write status', at('status', 'PUT', status, viewer), false);
await check('viewer cannot issue commands', at('commands/pending', 'PUT', { ...command, issuedBy: viewer.localId }, viewer), false);
await check('operator cannot spoof issuer', at('commands/pending', 'PUT', { ...command, issuedBy: admin.localId }, operator), false);
await check('operator issues OPEN', at('commands/pending', 'PUT', command, operator), true);
await check('new command cannot replace live pending action', at('commands/pending', 'PUT', next, operator), false);
await check('human cannot write acknowledgement', at('commands/acknowledgements/' + command.commandId, 'PUT', ack, admin), false);
await check('device cannot acknowledge mismatched action', at('commands/acknowledgements/' + command.commandId, 'PUT', { ...ack, action: 'CLOSE' }, device), false);
await check('device atomically updates position and acknowledges', database(devicePath, 'PATCH', {
  status: { ...status, gatePosition: 'OPEN', controlMode: 'MANUAL', lastCommandId: command.commandId },
  ['commands/acknowledgements/' + command.commandId]: ack,
}, device.idToken), true);
await check('acknowledgement is immutable', at('commands/acknowledgements/' + command.commandId, 'PUT', ack, device), false);
await check('operator issues next command after acknowledgement', at('commands/pending', 'PUT', next, operator), true);
await check('device reports stale heartbeat', at('status', 'PUT', { ...status, lastSeen: Date.now() - 60_000 }, device), true);
await check('seed an expired pending command',
  database(devicePath + '/commands/pending', 'PUT', { ...next, timestamp: Date.now() - 31_000 }, 'owner'), true);
await check('server rejects command while heartbeat is stale', at('commands/pending', 'PUT', { ...next, commandId: '-RpTestCommand000003' }, operator), false);
await check('restore a fresh heartbeat', at('status', 'PUT', status, device), true);
await check('delayed submission keeps its original deadline',
  at('commands/pending', 'PUT', { ...next, commandId: '-RpTestCommand000003', timestamp: Date.now() - 6000 }, operator), false);
await check('admin assigns viewer to another UID',
  database('userRoles/' + outsider.localId, 'PUT', { role: 'viewer' }, admin.idToken), true);
await check('admin console bootstrap required for admin roles',
  database('userRoles/' + outsider.localId, 'PUT', { role: 'admin' }, admin.idToken), false);
await check('viewer cannot self-promote',
  database('userRoles/' + viewer.localId, 'PUT', { role: 'admin' }, viewer.idToken), false);
await check('device cannot write its own role',
  database('userRoles/' + device.localId, 'PUT', { role: 'admin' }, device.idToken), false);
