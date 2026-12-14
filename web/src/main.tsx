import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import { startBackground } from './sync';
import { autoArchive } from './model';
import { refreshPush } from './push';
import './styles.css';

registerSW({ immediate: true });
startBackground();
void refreshPush();
void autoArchive();
setInterval(() => void autoArchive(), 60 * 60_000);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
