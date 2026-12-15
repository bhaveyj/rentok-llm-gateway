import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { geminiProvider } from './gemini.js';
import { openAiProvider } from './provider.js';
import { connect, GatewayStore } from './store.js';

async function main() {
  const config = loadConfig();
  const pool = connect(config.databaseUrl);
  const store = new GatewayStore(pool);

  try {
    await store.ready();
  } catch {
    await pool.end();
    throw new Error('Database unavailable or schema missing. Run npm run db:migrate first.');
  }

  const fallback = config.fallback ? geminiProvider(config.fallback) : undefined;
  const app = createApp(store, openAiProvider(config.provider), fallback);
  const server = app.listen(config.port, config.host, () => {
    console.log(`Gateway listening on port ${config.port}.`);
  });

  server.once('error', () => {
    console.error(`Gateway could not listen on port ${config.port}.`);
    process.exitCode = 1;
    void pool.end();
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => server.close(() => { void pool.end(); }));
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
