import { config } from './config.js';
import { migrate } from './db.js';
import { createApp } from './app.js';
import { startMailPoller } from './mail.js';

await migrate();
createApp().listen(config.port, () => console.log(`Clearly API listening on :${config.port}`));
startMailPoller();
