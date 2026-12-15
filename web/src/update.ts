import { registerSW } from 'virtual:pwa-register';

/** When this copy of the app was built, shown in Settings. */
export const BUILT_AT: string = __BUILD_TIME__;

let registration: ServiceWorkerRegistration | undefined;
let lastCheck = 0;

/**
 * Keep the installed app current. A new version is fetched when the app
 * starts, when it comes back to the screen (phones resume apps rather than
 * restart them) and once an hour; once it is in, the page reloads itself.
 */
export function startUpdates() {
  registerSW({
    immediate: true,
    onRegisteredSW(_url, r) {
      registration = r;
      if (!r) return;
      const check = () => {
        if (!navigator.onLine || Date.now() - lastCheck < 60_000) return;
        lastCheck = Date.now();
        r.update().catch(() => {});
      };
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
      window.addEventListener('online', check);
      setInterval(check, 60 * 60_000);
    },
  });
}

/** Look for a newer version now. 'updating' means it is coming and the page will reload. */
export async function checkForUpdate(): Promise<'updating' | 'latest' | 'unavailable'> {
  if (!registration) return 'unavailable';
  lastCheck = Date.now();
  await registration.update();
  return registration.installing || registration.waiting ? 'updating' : 'latest';
}
