import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';

const config = loadConfig();
const db = await openDb({ url: config.DATABASE_URL, dir: '.data/pg' });
const server = createApp(db, config).listen(config.PORT, () => {
  console.log(`Order API on port ${config.PORT} using ${config.DATABASE_URL ? 'PostgreSQL' : 'embedded PGlite (.data/pg)'}; docs at /docs`);
});

// Finish requests in progress before exiting, so a deploy never cuts off an order half way.
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => {
  server.close(async () => { await db.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
});
