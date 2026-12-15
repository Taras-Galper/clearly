import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startBackground } from './sync';
import { autoArchive } from './model';
import { refreshPush } from './push';
import { startUpdates } from './update';
import './styles.css';

startUpdates();
startBackground();
void refreshPush();
void autoArchive();
setInterval(() => void autoArchive(), 60 * 60_000);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
