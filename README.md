# FloodGate 01

This workspace contains the Phase 1 architecture, Phase 2 Firebase rules and setup, Phase 3 React dashboard, and updated Phase 4 bench sketch. Production firmware and integration depend on the measured calibration and bench verification.

## Layout

- `docs/architecture.md` defines device ownership, security boundaries and the shared Android-ready contract.
- `database.rules.json` and `firebase.json` configure Realtime Database and the emulators.
- `src/` contains the React dashboard, Firebase listeners and protected controls.
- `scripts/simulate.mjs` supplies synthetic data and acknowledges commands through a local authenticated device account.
- `scripts/check-rules.mjs` checks permissions and command transitions in a separate emulator namespace.
- `firmware/BenchCalibration/BenchCalibration.ino` contains the standalone component, calibration and HTTPS diagnostic sketch. See [bench instructions](docs/bench.md).
- `docs/validation.md` lists the checks for architecture, rules, dashboard and hardware.

## Install

Use Node.js 22.12+ and npm. The exact direct versions are in `package.json` and the dependency tree is pinned by the lockfile. For the Firebase emulators, install Firebase CLI 15.34.1 and Java 21. In PowerShell, run:

```powershell
npm ci
npm run build
```

## Run with a simulated ESP32

Use three terminals from the workspace root.

```powershell
npx firebase-tools@15.34.1 emulators:start --project demo-floodgate --only auth,database
```

```powershell
node scripts/simulate.mjs
```

```powershell
$env:VITE_FIREBASE_EMULATORS='true'
npm run dev
```

Open the URL Vite prints. Sign in as `admin@floodgate.test`, `operator@floodgate.test` or `viewer@floodgate.test` with the local password printed by the simulator. The simulator only connects to loopback and uses the emulator's privileged seed access for fixture setup. Command processing and telemetry writes use the simulated device's Firebase Auth identity. Enter `wet`, `dry`, `offline`, `online`, `fault`, `healthy` or `reject` in the simulator. Enter `offline` and wait 20 seconds to test heartbeat expiry while Firebase stays connected.

With the emulators running, execute `node scripts/check-rules.mjs` to verify role permissions, the one-command slot, acknowledgement integrity and server-side heartbeat checks.

## Configure Firebase

1. Create or select the Firebase project. In Authentication, enable Email/Password and create separate human and dedicated device accounts. Copy their UIDs. Use unique passwords and keep the device password in private provisioning storage.
2. Create Realtime Database in locked mode. Register a Web app under Project settings and copy its Firebase config.
3. Deploy only the RTDB rules to your explicitly selected project using `npx firebase-tools@15.34.1 login` and `npx firebase-tools@15.34.1 deploy --only database --project YOUR_PROJECT_ID`. Review existing rules and select the intended project before deploying.
4. In the Realtime Database Console, set `deviceBindings/floodgate_01` to the device UID as a string and create `userRoles/ADMIN_UID/role` with value `admin`. Create test operator and viewer accounts in Authentication. Use User Management to grant roles by UID. Changes to admin roles and account creation or disabling require Firebase Console access.
5. Copy `.env.example` to `.env.local`. Paste your Web app settings and set `VITE_FIREBASE_EMULATORS=false`. Keep the emulator flag out of the shell used for the production build. Restart Vite after changing env values. Web SDK configuration is public metadata. Device credentials, service-account keys and database secrets must stay out of the web environment.
6. Sign in and check the role. The dashboard will report the device offline until an ESP32 publishes fresh status. Leave unmeasured production threshold and servo settings unset until bench validation. The Settings page takes raw ADC threshold and hysteresis counts. The firmware will obtain calibration and polarity from the bench process.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Sign-in fails | Verify the email/password provider, credentials, emulator flag and authentication endpoint. |
| Sign-in succeeds but access is denied | Check the UID's role in the configured project and confirm the RTDB URL. |
| Command buttons disabled | Check the role, Firebase connection, current heartbeat and whether a command is already pending. |
| Command timed out | Check device serial logs, compare the pending ID with acknowledgements and check actual device state before retrying. |
| Graph has no percent readings | Check calibration and optional `percentage` values in history. |
| Emulator refuses to start | Check Java 21, ports 9000 and 9099, and emulator binary downloads. |
| GPIO or servo behavior differs | Check boot strapping on GPIO15, the common ground, sensor polarity and servo travel at the bench. |
