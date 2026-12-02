import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app.js';

export function registerHealthRoutes(app: FastifyInstance, deps: AppDeps): void {
  const live = async (): Promise<{ status: 'ok' }> => ({ status: 'ok' });

  // Liveness: no dependency checks.
  app.get('/api/v1/health/live', live);
  app.get('/health/live', live);

  // Readiness: DB ping + storage ping. 200 when both are up, 503 otherwise.
  app.get('/api/v1/health', async (_request, reply) => {
    const checks: { database: string; object_storage: string } = {
      database: 'ok',
      object_storage: 'ok',
    };
    let healthy = true;

    try {
      await deps.db.query('SELECT 1');
    } catch {
      checks.database = 'degraded';
      healthy = false;
    }

    try {
      const storageOk = await deps.storage.health();
      if (!storageOk) {
        checks.object_storage = 'degraded';
        healthy = false;
      }
    } catch {
      checks.object_storage = 'degraded';
      healthy = false;
    }

    return reply.status(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'unavailable',
      version: deps.config.appVersion,
      checks,
      time: new Date().toISOString(),
    });
  });
}
