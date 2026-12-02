import { buildApp, loadConfig } from './app.js';

const config = loadConfig();
const app = buildApp({ logger: true });

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, 'shutdown failed');
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  const address = await app.listen({ host: config.host, port: config.port });
  app.log.info({ address }, 'template-gallery api listening');
} catch (error) {
  app.log.error({ err: error }, 'failed to start');
  process.exit(1);
}
