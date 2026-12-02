import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface StorageDriver {
  readonly kind: 'fs' | 's3';
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  publicUrl(key: string): string;
  health(): Promise<boolean>;
}

function assertSafeKey(key: string): void {
  if (!/^[A-Za-z0-9._/-]+$/.test(key) || key.includes('..') || key.startsWith('/')) {
    throw new Error(`Unsafe storage key: ${key}`);
  }
}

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

/** Production driver stub: the S3 interface exists, the SDK is intentionally absent locally. */
export class S3Storage implements StorageDriver {
  readonly kind = 's3' as const;
  private readonly reason =
    'S3 storage is not configured locally (ADR 0002); set STORAGE_DRIVER=fs';

  async put(_key: string, _body: Buffer, _contentType: string): Promise<void> {
    throw new Error(this.reason);
  }

  async get(_key: string): Promise<Buffer | null> {
    throw new Error(this.reason);
  }

  async delete(_key: string): Promise<void> {
    throw new Error(this.reason);
  }

  publicUrl(key: string): string {
    return key;
  }

  async health(): Promise<boolean> {
    return false;
  }
}

export function createStorage(
  driver: string,
  root: string,
  publicBaseUrl: string,
): StorageDriver {
  if (driver === 's3') return new S3Storage();
  return new FsStorage(root, publicBaseUrl);
}

export function contentAddress(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}
