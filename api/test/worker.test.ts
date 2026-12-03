import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../src/db.js';
import type { StorageDriver } from '../src/storage/index.js';
import { createRenderer, type PlaywrightLoader, type Renderer } from '../src/renderer.js';
import {
  thumbnailKey,
  ThumbnailWorker,
  workerEnabled,
  type WorkerLogger,
} from '../src/worker.js';
import { createApiKey, makeApp, payload, publish, resetDb } from './helpers.js';

// A static `import 'playwright'` anywhere in the worker/renderer modules would
// trip this factory. THUMBNAILS=off must never load the browser package.
const playwrightModule = vi.hoisted(() => ({ imported: false }));
vi.mock('playwright', () => {
  playwrightModule.imported = true;
  return {
    chromium: {
      launch: async () => {
        throw new Error('the real Playwright browser must not launch in tests');
      },
    },
  };
});

const silentLogger: WorkerLogger = { info() {}, warn() {}, error() {} };

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

class RecordingStorage implements StorageDriver {
  readonly kind = 'fs' as const;
  readonly puts: Array<{ key: string; body: Buffer; contentType: string }> = [];
  readonly deletes: string[] = [];

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    this.puts.push({ key, body, contentType });
  }

  async get(): Promise<Buffer | null> {
    return null;
  }

  async delete(key: string): Promise<void> {
    this.deletes.push(key);
  }

  publicUrl(key: string): string {
    return `https://cdn.example.com/${key}`;
  }

  async health(): Promise<boolean> {
    return true;
  }
}

class FakeRenderer implements Renderer {
  readonly calls: string[] = [];

  constructor(
    private readonly impl: (html: string) => Promise<Buffer> = async () => Buffer.from('webp'),
  ) {}

  async render(html: string): Promise<Buffer> {
    this.calls.push(html);
    return this.impl(html);
  }
}

interface SeededJob {
  templateId: string;
  versionId: string;
  jobId: string;
  previewHtml: string;
}

let slugCounter = 0;

async function seedJob(db: Db, options: { status?: string } = {}): Promise<SeededJob> {
  slugCounter += 1;
  const slug = `template-${Date.now()}-${slugCounter}`;
  const previewHtml = '<!doctype html><html><body><h1>Hello thumbnail</h1></body></html>';

  const template = await db.query<{ id: string }>(
    `INSERT INTO email_template (slug, name, status, source_agent, search_tsv)
     VALUES ($1, $2, $3, 'test-agent', setweight(to_tsvector('english', $1), 'A'))
     RETURNING id`,
    [slug, 'Thumbnail Template', options.status ?? 'active'],
  );
  const templateId = template.rows[0]!.id;

  const version = await db.query<{ id: string }>(
    `INSERT INTO template_version
       (template_id, version, subject, html, preview_html, content_hash)
     VALUES ($1, 1, $2, $3, $4, $5)
     RETURNING id`,
    [
      templateId,
      'Hello',
      '<p>raw html</p>',
      previewHtml,
      createHash('sha256').update(slug).digest('hex'),
    ],
  );
  const versionId = version.rows[0]!.id;

  await db.query(`UPDATE email_template SET current_version_id = $2 WHERE id = $1`, [
    templateId,
    versionId,
  ]);

  const job = await db.query<{ id: string }>(
    `INSERT INTO thumbnail_job (version_id, status) VALUES ($1, 'pending') RETURNING id`,
    [versionId],
  );

  return { templateId, versionId, jobId: job.rows[0]!.id, previewHtml };
}

async function jobRow(db: Db, jobId: string) {
  const result = await db.query<{
    status: string;
    attempts: number;
    finished_at: Date | null;
  }>(`SELECT status, attempts, finished_at FROM thumbnail_job WHERE id = $1`, [jobId]);
  return result.rows[0] ?? null;
}

async function versionRow(db: Db, versionId: string) {
  const result = await db.query<{ thumbnail_url: string | null }>(
    `SELECT thumbnail_url FROM template_version WHERE id = $1`,
    [versionId],
  );
  return result.rows[0] ?? null;
}

async function templateRow(db: Db, templateId: string) {
  const result = await db.query<{
    status: string;
    thumbnail_state: string;
    current_version_id: string | null;
  }>(`SELECT status, thumbnail_state, current_version_id FROM email_template WHERE id = $1`, [
    templateId,
  ]);
  return result.rows[0] ?? null;
}

async function countJobs(db: Db): Promise<number> {
  const result = await db.query<{ count: string }>(`SELECT count(*) FROM thumbnail_job`);
  return Number(result.rows[0]!.count);
}

let db: Db;

beforeEach(async () => {
  db = createDb();
  await resetDb(db);
});

afterEach(async () => {
  await db.close();
});

describe('thumbnail worker — success path', () => {
  it('renders the sanitized preview, stores WebP, updates the rows and deletes the job', async () => {
    const seeded = await seedJob(db);
    const storage = new RecordingStorage();
    const renderer = new FakeRenderer(async () => Buffer.from('fake-webp-bytes'));
    const worker = new ThumbnailWorker({ db, storage, renderer, logger: silentLogger });

    await expect(worker.runOnce()).resolves.toBe('done');

    expect(renderer.calls).toEqual([seeded.previewHtml]);

    const key = thumbnailKey(seeded.templateId, 1);
    expect(key).toBe(`templates/${seeded.templateId}/versions/1/thumbnail.webp`);
    expect(storage.puts).toEqual([
      { key, body: Buffer.from('fake-webp-bytes'), contentType: 'image/webp' },
    ]);

    expect(await versionRow(db, seeded.versionId)).toEqual({
      thumbnail_url: `https://cdn.example.com/${key}`,
    });
    expect(await templateRow(db, seeded.templateId)).toMatchObject({
      thumbnail_state: 'ready',
      current_version_id: seeded.versionId,
    });
    expect(await countJobs(db)).toBe(0);

    // Nothing left to claim.
    await expect(worker.runOnce()).resolves.toBe('idle');
  });
});

describe('thumbnail worker — two workers, one job (SKIP LOCKED)', () => {
  it('claims the job exactly once under concurrent workers', async () => {
    const seeded = await seedJob(db);
    const otherDb = createDb();
    const storage = new RecordingStorage();
    const started = deferred();
    const release = deferred();

    const renderer = new FakeRenderer(async () => {
      started.resolve();
      await release.promise;
      return Buffer.from('webp');
    });

    const workerA = new ThumbnailWorker({ db, storage, renderer, logger: silentLogger });
    const workerB = new ThumbnailWorker({
      db: otherDb,
      storage,
      renderer,
      logger: silentLogger,
    });

    try {
      const runA = workerA.runOnce();
      await started.promise; // A holds the row and is inside the render

      const outcomeB = await workerB.runOnce();
      expect(outcomeB).toBe('idle');
      expect(renderer.calls).toHaveLength(1);
      expect(storage.puts).toHaveLength(0);

      release.resolve();
      await expect(runA).resolves.toBe('done');

      expect(renderer.calls).toHaveLength(1);
      expect(storage.puts).toHaveLength(1);
      expect(await countJobs(db)).toBe(0);
      expect(await versionRow(db, seeded.versionId)).toMatchObject({
        thumbnail_url: `https://cdn.example.com/${thumbnailKey(seeded.templateId, 1)}`,
      });
    } finally {
      release.resolve();
      await otherDb.close();
    }
  });
});

describe('thumbnail worker — failure path (3 attempts)', () => {
  it('retries with backoff, marks the job failed and the template stays published', async () => {
    const seeded = await seedJob(db);
    const storage = new RecordingStorage();
    const delays: number[] = [];
    const renderer = new FakeRenderer(async () => {
      throw new Error('chromium exploded');
    });
    const worker = new ThumbnailWorker({
      db,
      storage,
      renderer,
      logger: silentLogger,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    await expect(worker.runOnce()).resolves.toBe('failed');

    expect(renderer.calls).toHaveLength(3);
    expect(delays).toEqual([2000, 4000]);

    const job = await jobRow(db, seeded.jobId);
    expect(job).toMatchObject({ status: 'failed', attempts: 3 });
    expect(job!.finished_at).not.toBeNull();

    expect(await versionRow(db, seeded.versionId)).toEqual({ thumbnail_url: null });
    expect(await templateRow(db, seeded.templateId)).toMatchObject({
      status: 'active',
      thumbnail_state: 'failed',
      current_version_id: seeded.versionId,
    });

    // A terminal failed row is never claimed again.
    await expect(worker.runOnce()).resolves.toBe('idle');
    expect(renderer.calls).toHaveLength(3);
    expect(storage.puts).toHaveLength(0);
  });

  it('recovers on a retry: a transient failure still produces the thumbnail', async () => {
    const seeded = await seedJob(db);
    const storage = new RecordingStorage();
    let attempt = 0;
    const renderer = new FakeRenderer(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('transient');
      return Buffer.from('webp');
    });
    const worker = new ThumbnailWorker({
      db,
      storage,
      renderer,
      logger: silentLogger,
      sleep: async () => {},
    });

    await expect(worker.runOnce()).resolves.toBe('done');
    expect(renderer.calls).toHaveLength(2);
    expect(storage.puts).toHaveLength(1);
    expect(await countJobs(db)).toBe(0);
    expect(await templateRow(db, seeded.templateId)).toMatchObject({ thumbnail_state: 'ready' });
  });
});

describe('thumbnail worker — graceful shutdown', () => {
  it('finishes the current job, then stops without claiming another', async () => {
    const seeded = await seedJob(db);
    const storage = new RecordingStorage();
    const started = deferred();
    const release = deferred();
    const renderer = new FakeRenderer(async () => {
      started.resolve();
      await release.promise;
      return Buffer.from('webp');
    });
    const worker = new ThumbnailWorker({
      db,
      storage,
      renderer,
      logger: silentLogger,
      sleep: async () => {},
    });

    let stopping = false;
    const running = worker.run({ shouldStop: () => stopping });

    await started.promise;
    stopping = true; // SIGTERM arrives mid-render
    release.resolve();

    await expect(running).resolves.toBeUndefined();
    expect(renderer.calls).toHaveLength(1);
    expect(await countJobs(db)).toBe(0);
    expect(await templateRow(db, seeded.templateId)).toMatchObject({ thumbnail_state: 'ready' });
  });
});

describe('THUMBNAILS gate (D3)', () => {
  it('does not touch Playwright when thumbnails are off', () => {
    const loader = vi.fn<PlaywrightLoader>(async () => {
      throw new Error('playwright must not be imported while THUMBNAILS=off');
    });

    expect(workerEnabled({ thumbnails: 'off' })).toBe(false);
    expect(createRenderer({ thumbnails: 'off' }, { loadPlaywright: loader })).toBeNull();
    expect(loader).not.toHaveBeenCalled();
    expect(playwrightModule.imported).toBe(false);
  });

  it('loads Playwright lazily, only on render, when thumbnails are on', async () => {
    let loaded = false;
    const loader: PlaywrightLoader = async () => {
      loaded = true;
      throw new Error('no browser on this host');
    };

    expect(workerEnabled({ thumbnails: 'on' })).toBe(true);
    const renderer = createRenderer({ thumbnails: 'on' }, { loadPlaywright: loader });
    expect(renderer).not.toBeNull();
    expect(loaded).toBe(false); // constructing the renderer imports nothing

    await expect(renderer!.render('<html></html>')).rejects.toThrow('no browser on this host');
    expect(loaded).toBe(true);
  });

  it('publishes with THUMBNAILS=off and writes no job; THUMBNAILS=on writes one', async () => {
    const off = await makeApp({ config: { thumbnails: 'off' } });
    try {
      const key = await createApiKey(off.db);
      const response = await publish(
        off.app,
        key,
        payload({ slug: 'thumbnails-off', name: 'Thumbnails Off' }),
      );
      expect(response.statusCode).toBe(201);
      expect(await countJobs(off.db)).toBe(0);
    } finally {
      await off.close();
    }

    const on = await makeApp({ config: { thumbnails: 'on' } });
    try {
      const key = await createApiKey(on.db);
      const response = await publish(
        on.app,
        key,
        payload({ slug: 'thumbnails-on', name: 'Thumbnails On' }),
      );
      expect(response.statusCode).toBe(201);
      expect(await countJobs(on.db)).toBe(1);
      const state = await on.db.query<{ thumbnail_state: string }>(
        `SELECT thumbnail_state FROM email_template WHERE slug = 'thumbnails-on'`,
      );
      expect(state.rows[0]!.thumbnail_state).toBe('pending');
    } finally {
      await on.close();
    }
  });
});
