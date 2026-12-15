import { config } from './config.js';
import { migrate } from './db.js';
import { createApp } from './app.js';
import { startMailPoller } from './mail.js';
import { startPushScheduler } from './push.js';
import { startTelegram } from './telegram.js';

// No top-level await: Hostinger's Node.js runner loads this file with
// require(), which refuses ES modules that use it.
migrate()
  .then(() => {
    createApp().listen(config.port, () => console.log(`Clearly API listening on :${config.port}`));
    startMailPoller();
    startPushScheduler();
    startTelegram().catch((err) => console.error('Telegram start failed:', err.message));
  })
  .catch((err) => {
    console.error('Clearly failed to start:', err);
    process.exit(1);
  });
