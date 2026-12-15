import { config } from './config.js';
import { migrate } from './db.js';
import { createApp } from './app.js';
import { startMailPoller } from './mail.js';
import { loadPushKeys, startPushScheduler } from './push.js';
import { startTelegram } from './telegram.js';

// No top-level await: Hostinger's Node.js runner loads this file with
// require(), which refuses ES modules that use it.
migrate()
  .then(() => {
    createApp().listen(config.port, () => console.log(`Clearly API listening on :${config.port}`));
    startMailPoller();
    loadPushKeys()
      .then(startPushScheduler)
      .catch((err) => console.error('Push keys could not be loaded:', err.message));
    startTelegram().catch((err) => console.error('Telegram start failed:', err.message));
  })
  .catch((err) => {
    console.error('Clearly failed to start:', err);
    process.exit(1);
  });
