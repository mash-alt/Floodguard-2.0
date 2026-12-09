import { createRoot } from 'react-dom/client';
import { App } from './App';
import { connect } from './firebase';
import './style.css';

const root = createRoot(document.getElementById('root')!);
try {
  root.render(<App connection={connect()} />);
} catch (error) {
  root.render(<main className="login"><section className="panel">
    <h1>FloodGate 01</h1><p role="alert">{(error as Error).message}</p>
  </section></main>);
}
