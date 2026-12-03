import type { StorageDriver } from './index.js';
import { assertSafeKey } from './keys.js';

/**
 * Configuration for the S3-compatible driver, read from `S3_*` / `CDN_BASE_URL`
 * by `loadConfig()` (app.ts). `endpoint` + `forcePathStyle` are what make this
 * work against MinIO locally and R2/S3 in production (ADR 0004 D5).
 */
export interface S3StorageConfig {
  region: string;
  bucket: string;
  endpoint?: string | null;
  accessKeyId: string;
  secretAccessKey: string;
  /** MinIO needs path-style addressing; AWS/R2 use virtual-hosted-style. */
  forcePathStyle?: boolean;
  /** Public CDN origin for `publicUrl()`; falls back to the endpoint. */
  cdnBaseUrl?: string | null;
}

/**
 * The only thing `S3Storage` needs from `@aws-sdk/client-s3`'s `S3Client`.
 * Tests substitute a plain object with `send()`; production gets the real
 * client constructed behind this seam.
 */
export interface S3ClientLike {
  send(command: { readonly input?: unknown }): Promise<unknown>;
}

type S3Sdk = typeof import('@aws-sdk/client-s3');
export type S3SdkLoader = () => Promise<S3Sdk>;

interface S3StorageOptions {
  /** Injected client (tests). When absent the SDK client is built lazily. */
  client?: S3ClientLike;
  /** Injected SDK loader (tests / advanced wiring). */
  loadSdk?: S3SdkLoader;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function isNotFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
    $response?: { statusCode?: number };
  };
  if (candidate.name === 'NoSuchKey' || candidate.name === 'NotFound') return true;
  if (candidate.Code === 'NoSuchKey' || candidate.Code === 'NotFound') return true;
  return (
    candidate.$metadata?.httpStatusCode === 404 || candidate.$response?.statusCode === 404
  );
}

async function bodyToBuffer(body: unknown): Promise<Buffer> {
  if (body === null || body === undefined) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);

  const transformable = body as { transformToByteArray?: () => Promise<Uint8Array> };
  if (typeof transformable.transformToByteArray === 'function') {
    return Buffer.from(await transformable.transformToByteArray());
  }

  const iterable = body as Partial<AsyncIterable<Uint8Array | string>>;
  if (typeof iterable[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    for await (const chunk of iterable as AsyncIterable<Uint8Array | string>) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  throw new Error('S3 GetObject response had an unsupported Body type');
}

/**
 * Real S3-compatible storage (spec §9.1). The `StorageDriver` interface is
 * frozen; everything S3-specific stays inside this class.
 *
 * The SDK is imported dynamically on first use, so an `fs` deployment never
 * loads it, and tests can run with only a fake client.
 */
export class S3Storage implements StorageDriver {
  readonly kind = 's3' as const;

  private readonly config: S3StorageConfig;
  private readonly injectedClient?: S3ClientLike;
  private readonly loadSdk: S3SdkLoader;

  private sdkPromise?: Promise<S3Sdk>;
  private client?: S3ClientLike;

  constructor(config: S3StorageConfig, options: S3StorageOptions = {}) {
    if (!config.bucket || config.bucket.trim().length === 0) {
      throw new Error('S3 storage requires S3_BUCKET to be set (STORAGE_DRIVER=s3).');
    }
    this.config = { ...config, bucket: config.bucket.trim() };
    this.injectedClient = options.client;
    this.loadSdk = options.loadSdk ?? (() => import('@aws-sdk/client-s3'));
  }

  private sdk(): Promise<S3Sdk> {
    // Memoized: the SDK is loaded once per process, and only when S3 is used.
    this.sdkPromise ??= this.loadSdk();
    return this.sdkPromise;
  }

  private async sdkClient(): Promise<S3ClientLike> {
    if (this.injectedClient) return this.injectedClient;
    if (this.client) return this.client;
    const sdk = await this.sdk();
    const credentials =
      this.config.accessKeyId && this.config.secretAccessKey
        ? {
            accessKeyId: this.config.accessKeyId,
            secretAccessKey: this.config.secretAccessKey,
          }
        : undefined;
    this.client = new sdk.S3Client({
      region: this.config.region,
      endpoint: this.config.endpoint ?? undefined,
      forcePathStyle: this.config.forcePathStyle === true,
      ...(credentials ? { credentials } : {}),
    });
    return this.client;
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    assertSafeKey(key);
    const sdk = await this.sdk();
    const client = await this.sdkClient();
    await client.send(
      new sdk.PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.byteLength,
      }),
    );
  }

  async get(key: string): Promise<Buffer | null> {
    assertSafeKey(key);
    const sdk = await this.sdk();
    const client = await this.sdkClient();
    try {
      const response = (await client.send(
        new sdk.GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
      )) as { Body?: unknown };
      return await bodyToBuffer(response.Body);
    } catch (error) {
      // Missing object is a normal read miss for the storage contract.
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    const sdk = await this.sdk();
    const client = await this.sdkClient();
    try {
      await client.send(
        new sdk.DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
    } catch (error) {
      // S3 DELETE is already idempotent; tolerate a 404 from S3-compatible
      // providers that answer 404 for a missing key instead of 204.
      if (!isNotFound(error)) throw error;
    }
  }

  publicUrl(key: string): string {
    assertSafeKey(key);
    const cdn = this.config.cdnBaseUrl?.trim();
    if (cdn) return `${stripTrailingSlash(cdn)}/${key}`;

    const endpoint = this.config.endpoint?.trim();
    if (endpoint) {
      const url = new URL(endpoint);
      if (this.config.forcePathStyle === true) {
        return `${stripTrailingSlash(endpoint)}/${this.config.bucket}/${key}`;
      }
      const basePath = stripTrailingSlash(url.pathname);
      return `${url.protocol}//${this.config.bucket}.${url.host}${basePath}/${key}`;
    }

    return `https://${this.config.bucket}.s3.${this.config.region}.amazonaws.com/${key}`;
  }

  async health(): Promise<boolean> {
    try {
      const sdk = await this.sdk();
      const client = await this.sdkClient();
      await client.send(new sdk.HeadBucketCommand({ Bucket: this.config.bucket }));
      return true;
    } catch {
      return false;
    }
  }
}
