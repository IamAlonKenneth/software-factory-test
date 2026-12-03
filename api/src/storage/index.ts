import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assertSafeKey } from './keys.js';
import {
  S3Storage as S3StorageImpl,
  type S3ClientLike,
  type S3StorageConfig,
  type S3SdkLoader,
} from './s3.js';

export interface StorageDriver {
  readonly kind: 'fs' | 's3';
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  publicUrl(key: string): string;
  health(): Promise<boolean>;
}

export { S3Storage } from './s3.js';
export type { S3ClientLike, S3StorageConfig, S3SdkLoader } from './s3.js';

export class FsStorage implements StorageDriver {
  readonly kind = 'fs' as const;
  private readonly root: string;
  private readonly baseUrl: string;

  constructor(root: string, baseUrl: string) {
    this.root = path.resolve(root);
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private resolveKey(key: string): string {
    assertSafeKey(key);
    const full = path.resolve(this.root, key);
    if (full !== this.root && !full.startsWith(this.root + path.sep)) {
      throw new Error(`Storage key escapes root: ${key}`);
    }
    return full;
  }

  async put(key: string, body: Buffer, _contentType: string): Promise<void> {
    const full = this.resolveKey(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, body);
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(this.resolveKey(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await fs.unlink(this.resolveKey(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  publicUrl(key: string): string {
    return `${this.baseUrl}/${key}`;
  }

  async health(): Promise<boolean> {
    try {
      await fs.mkdir(this.root, { recursive: true });
      await fs.access(this.root, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Factory used by the API and the worker. `fs` stays the default and is
 * behaviourally unchanged; `s3` requires `S3_*` configuration.
 */
export interface StorageFactoryOptions {
  s3?: S3StorageConfig;
  /** Injected S3 client (tests). Production builds the SDK client lazily. */
  s3Client?: S3ClientLike;
}

export function createStorage(
  driver: string,
  root: string,
  publicBaseUrl: string,
  options: StorageFactoryOptions = {},
): StorageDriver {
  if (driver === 's3') {
    if (!options.s3) {
      throw new Error(
        'STORAGE_DRIVER=s3 requires S3 configuration: set S3_REGION, S3_BUCKET, ' +
          'S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (and S3_ENDPOINT for MinIO/R2).',
      );
    }
    return new S3StorageImpl(options.s3, { client: options.s3Client });
  }
  return new FsStorage(root, publicBaseUrl);
}

export function contentAddress(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}
