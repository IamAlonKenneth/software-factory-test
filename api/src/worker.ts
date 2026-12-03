/**
 * Thumbnail worker (spec §9.3, ADR 0004 D3).
 *
 * A separate process from the API (`node dist/worker.js`): the API must never
 * block on a browser, and Chromium only exists in the worker image. Work is
 * pulled from the `thumbnail_job` outbox so publishing never waits on a render.
 *
 * Everything except the thin `main()` at the bottom is injectable — the queue,
 * the renderer, the storage driver and `sleep` are constructor arguments, which
 * is what makes the pipeline provable on a host with no Chromium and no S3.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { QueryResultRow } from 'pg';
import { createDb, withTransaction, type Db } from './db.js';
import { createStorage, type StorageDriver } from './storage/index.js';
import { loadConfig } from './app.js';
import { formatStartupError } from './errors.js';
import { createRenderer, type Renderer } from './renderer.js';

export interface WorkerLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

const consoleLogger: WorkerLogger = {
  info: (message, meta) => console.log(message, meta ?? ''),
  warn: (message, meta) => console.warn(message, meta ?? ''),
  error: (message, meta) => console.error(message, meta ?? ''),
};

export const THUMBNAIL_MAX_ATTEMPTS = 3;
/** §9.3 failure path: backoff between attempts. */
export const DEFAULT_BACKOFF_MS = [2000, 4000, 8000];
export const DEFAULT_POLL_MS = 2000;

/** §9.1 key scheme: server-owned UUID + integer, never an agent string. */
export function thumbnailKey(templateId: string, version: number): string {
  return `templates/${templateId}/versions/${version}/thumbnail.webp`;
}

interface JobRow extends QueryResultRow {
  id: string;
  version_id: string;
  attempts: number;
}

interface VersionRow extends QueryResultRow {
  template_id: string;
  version: number;
  preview_html: string;
}

export interface ClaimedJob {
  jobId: string;
  versionId: string;
  attempts: number;
  templateId: string;
  version: number;
  previewHtml: string;
}

export type JobOutcome = 'idle' | 'done' | 'failed';

export interface ThumbnailWorkerOptions {
  db: Db;
  storage: StorageDriver;
  renderer: Renderer;
  pollMs?: number;
  maxAttempts?: number;
  backoffMs?: number[];
  /** Injected in tests so retries do not actually wait. */
  sleep?: (ms: number) => Promise<void>;
  logger?: WorkerLogger;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ThumbnailWorker {
  private readonly db: Db;
  private readonly storage: StorageDriver;
  private readonly renderer: Renderer;
  private readonly pollMs: number;
  private readonly maxAttempts: number;
  private readonly backoffMs: number[];
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger: WorkerLogger;

  constructor(options: ThumbnailWorkerOptions) {
    this.db = options.db;
    this.storage = options.storage;
    this.renderer = options.renderer;
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.maxAttempts = options.maxAttempts ?? THUMBNAIL_MAX_ATTEMPTS;
    this.backoffMs = options.backoffMs ?? DEFAULT_BACKOFF_MS;
    this.sleep = options.sleep ?? defaultSleep;
    this.logger = options.logger ?? consoleLogger;
  }

  /**
   * §9.3 step 1: claim one pending row atomically. `FOR UPDATE SKIP LOCKED`
   * means two workers polling at the same time can never render the same job.
   * One statement, so the claim commits atomically.
   */
  async claim(): Promise<ClaimedJob | null> {
    const claimed = await this.db.query<JobRow>(
      `UPDATE thumbnail_job j
          SET status = 'running', claimed_at = now()
        WHERE j.id = (
          SELECT id FROM thumbnail_job
           WHERE status = 'pending'
           ORDER BY created_at
           FOR UPDATE SKIP LOCKED
           LIMIT 1
        )
        RETURNING j.id, j.version_id, j.attempts`,
    );
    const job = claimed.rows[0];
    if (!job) return null;

    const version = await this.db.query<VersionRow>(
      `SELECT template_id, version, preview_html FROM template_version WHERE id = $1`,
      [job.version_id],
    );
    const row = version.rows[0];
    if (!row) {
      // The version was deleted between claim and read (FK would normally
      // cascade the job away, so this is a race at worst). Drop the orphan.
      await this.db.query(`DELETE FROM thumbnail_job WHERE id = $1`, [job.id]);
      return null;
    }

    return {
      jobId: job.id,
      versionId: job.version_id,
      attempts: job.attempts,
      templateId: row.template_id,
      version: row.version,
      previewHtml: row.preview_html,
    };
  }

  /** One attempt: render → store → update rows → delete the job. */
  private async attempt(job: ClaimedJob): Promise<void> {
    if (job.previewHtml.trim().length === 0) {
      throw new Error('Version has no preview_html to render.');
    }
    const bytes = await this.renderer.render(job.previewHtml);
    const key = thumbnailKey(job.templateId, job.version);
    await this.storage.put(key, bytes, 'image/webp');
    const url = this.storage.publicUrl(key);

    await withTransaction(this.db, async (client) => {
      await client.query(`UPDATE template_version SET thumbnail_url = $2 WHERE id = $1`, [
        job.versionId,
        url,
      ]);
      // §9.3 step 5: only the template's current version drives the card state.
      await client.query(
        `UPDATE email_template
            SET thumbnail_state = 'ready'
          WHERE id = $1 AND current_version_id = $2`,
        [job.templateId, job.versionId],
      );
      await client.query(`DELETE FROM thumbnail_job WHERE id = $1`, [job.jobId]);
    });
    this.logger.info('thumbnail stored', {
      jobId: job.jobId,
      key,
      bytes: bytes.byteLength,
    });
  }

  /** §9.3 step 6: after the final attempt, mark the state and stop retrying. */
  private async markFailed(
    job: ClaimedJob,
    attempts: number,
    error: unknown,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    await withTransaction(this.db, async (client) => {
      // Kept (not deleted) for diagnosis, per §9.3; the row is terminal so it
      // is never claimed again and the outbox stays bounded.
      await client.query(
        `UPDATE thumbnail_job
            SET status = 'failed', attempts = $2, finished_at = now()
          WHERE id = $1`,
        [job.jobId, attempts],
      );
      await client.query(
        `UPDATE email_template
            SET thumbnail_state = 'failed'
          WHERE id = $1 AND current_version_id = $2`,
        [job.templateId, job.versionId],
      );
    });
    this.logger.error('thumbnail render failed permanently', {
      jobId: job.jobId,
      attempts,
      error: message,
    });
  }

  async process(job: ClaimedJob): Promise<'done' | 'failed'> {
    let attempts = job.attempts;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        await this.attempt(job);
        return 'done';
      } catch (error) {
        attempts += 1;
        await this.db.query(`UPDATE thumbnail_job SET attempts = $2 WHERE id = $1`, [
          job.jobId,
          attempts,
        ]);

        const message = error instanceof Error ? error.message : String(error);
        if (attempt >= this.maxAttempts) {
          await this.markFailed(job, attempts, error);
          return 'failed';
        }

        const delay = this.backoffMs[Math.min(attempt - 1, this.backoffMs.length - 1)] ?? 0;
        this.logger.warn('thumbnail attempt failed; retrying', {
          jobId: job.jobId,
          attempt,
          attempts,
          retryInMs: delay,
          error: message,
        });
        await this.sleep(delay);
      }
    }

    return 'failed';
  }

  /** Claim and process at most one job. Returns `idle` when the queue is empty. */
  async runOnce(): Promise<JobOutcome> {
    const job = await this.claim();
    if (!job) return 'idle';
    return this.process(job);
  }

  /**
   * §9.3 loop. `shouldStop` is checked between jobs, so a SIGTERM lets the
   * current render finish before the process exits.
   */
  async run(options: { shouldStop?: () => boolean } = {}): Promise<void> {
    const shouldStop = options.shouldStop ?? (() => false);
    while (!shouldStop()) {
      const outcome = await this.runOnce();
      if (outcome === 'idle' && !shouldStop()) {
        await this.sleep(this.pollMs);
      }
    }
  }
}

/** `THUMBNAILS=off` means the worker process must not start at all. */
export function workerEnabled(config: { thumbnails: 'on' | 'off' }): boolean {
  return config.thumbnails === 'on';
}

export async function main(): Promise<void> {
  const config = loadConfig();
  if (!workerEnabled(config)) {
    console.log('THUMBNAILS=off — thumbnail worker not started.');
    return;
  }

  const renderer = createRenderer(config);
  if (!renderer) {
    console.log('THUMBNAILS=off — thumbnail worker not started.');
    return;
  }

  const logger = consoleLogger;
  const dbLogger = {
    warn: (obj: Record<string, unknown>, message?: string) => logger.warn(message ?? 'database pool error', obj),
  };
  const db = createDb(undefined, dbLogger);
  const storage = createStorage(config.storageDriver, config.storageDir, config.publicBaseUrl, {
    s3: config.s3 ?? undefined,
  });
  const worker = new ThumbnailWorker({
    db,
    storage,
    renderer,
    pollMs: config.workerPollMs,
    logger,
  });

  let stopping = false;
  const shutdown = (signal: string): void => {
    stopping = true;
    logger.info('shutdown requested; finishing the current job', { signal });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  logger.info('thumbnail worker started', {
    pollMs: config.workerPollMs,
    storage: config.storageDriver,
  });
  try {
    await worker.run({ shouldStop: () => stopping });
  } finally {
    await db.close();
    logger.info('thumbnail worker stopped');
  }
}

function isEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  main().catch((error: unknown) => {
    console.error(formatStartupError(error));
    process.exit(1);
  });
}
