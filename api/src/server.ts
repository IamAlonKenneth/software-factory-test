import { buildApp, loadConfig } from './app.js';
import { formatStartupError } from './errors.js';

/**
 * P3-BUG-3: configuration errors (missing credentials, `STORAGE_DRIVER=s3`
 * without `S3_*`, an occupied port) print one `Error: <message>` line and exit
 * 1. A stack trace is an internal detail and only confuses the operator.
 */
async function start(): Promise<void> {
  try {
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

    const address = await app.listen({ host: config.host, port: config.port });
    app.log.info({ address }, 'template-gallery api listening');
  } catch (error) {
    console.error(formatStartupError(error));
    process.exit(1);
  }
}

void start();
