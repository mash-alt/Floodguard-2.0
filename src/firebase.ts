import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth } from 'firebase/auth';
import { connectDatabaseEmulator, getDatabase } from 'firebase/database';

export function connect() {
  const env = import.meta.env;
  const emulator = env.VITE_FIREBASE_EMULATORS === 'true';
  const config = emulator ? {
    apiKey: 'local-demo-key',
    projectId: 'demo-floodgate',
    databaseURL: 'http://127.0.0.1:9000/?ns=demo-floodgate-default-rtdb',
  } : {
    apiKey: env.VITE_FIREBASE_API_KEY,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: env.VITE_FIREBASE_PROJECT_ID,
    databaseURL: env.VITE_FIREBASE_DATABASE_URL,
    appId: env.VITE_FIREBASE_APP_ID,
  };

  if (Object.values(config).some(value => !value)) {
    throw new Error('Set the Firebase values in .env.local or enable the local emulators, then restart Vite.');
  }
  if (!emulator && new URL(config.databaseURL).protocol !== 'https:') {
    throw new Error('The Firebase database URL must use HTTPS.');
  }
  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = getDatabase(app);
  if (emulator) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectDatabaseEmulator(db, '127.0.0.1', 9000);
  }
  return { auth, db, emulator };
}
