import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { createStorage, S3Storage, type S3ClientLike, type S3StorageConfig } from '../src/storage/index.js';

/**
 * A fake S3 client: it records the command objects `S3Storage` sends and
 * returns scripted responses. No socket is opened, so these tests never touch
 * the network (the real SDK client is constructed lazily and is never used).
 */
class FakeS3Client implements S3ClientLike {
  readonly calls: Array<{ command: { readonly input?: unknown } }> = [];
  readonly responses: Array<
    { ok: true; value: unknown } | { ok: false; error: unknown }
  > = [];

  enqueue(value: unknown): void {
    this.responses.push({ ok: true, value });
  }

  enqueueError(error: unknown): void {
    this.responses.push({ ok: false, error });
  }

  async send(command: { readonly input?: unknown }): Promise<unknown> {
    this.calls.push({ command });
    const next = this.responses.shift();
    if (next && !next.ok) throw next.error;
    return next?.value ?? {};
  }
}

const CONFIG: S3StorageConfig = {
  region: 'eu-west-1',
  bucket: 'tg-assets-test',
  accessKeyId: 'test-access-key',
  secretAccessKey: 'test-secret-key',
  forcePathStyle: false,
  cdnBaseUrl: null,
};

function makeStorage(overrides: Partial<S3StorageConfig> = {}, client = new FakeS3Client()) {
  const storage = new S3Storage({ ...CONFIG, ...overrides }, { client });
  return { storage, client };
}

function notFound(name = 'NoSuchKey'): Error {
  const error = new Error('The specified key does not exist.');
  error.name = name;
  return error;
}

describe('S3Storage — put', () => {
  it('sends the buffer under the exact key with the given content type', async () => {
    const { storage, client } = makeStorage();
    const body = Buffer.from('<webp bytes>');

    await storage.put('templates/abc/versions/2/thumbnail.webp', body, 'image/webp');

    expect(client.calls).toHaveLength(1);
    const command = client.calls[0]!.command;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: 'tg-assets-test',
      Key: 'templates/abc/versions/2/thumbnail.webp',
      ContentType: 'image/webp',
      ContentLength: body.byteLength,
    });
    expect((command.input as { Body?: unknown }).Body).toBe(body);
  });

  it('rejects keys that could traverse outside the bucket', async () => {
    const { storage, client } = makeStorage();
    await expect(storage.put('../etc/passwd', Buffer.from('x'), 'text/plain')).rejects.toThrow(
      /Unsafe storage key/,
    );
    await expect(storage.put('/absolute', Buffer.from('x'), 'text/plain')).rejects.toThrow(
      /Unsafe storage key/,
    );
    expect(client.calls).toHaveLength(0);
  });
});

describe('S3Storage — get', () => {
  it('returns the object bytes', async () => {
    const { storage, client } = makeStorage();
    client.enqueue({
      Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3, 4]) },
    });

    const bytes = await storage.get('assets/deadbeef');

    expect(bytes).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(client.calls[0]!.command).toBeInstanceOf(GetObjectCommand);
    expect(client.calls[0]!.command.input).toMatchObject({
      Bucket: 'tg-assets-test',
      Key: 'assets/deadbeef',
    });
  });

  it('also accepts a stream Body', async () => {
    const { storage, client } = makeStorage();
    client.enqueue({
      Body: (async function* () {
        yield Buffer.from('ab');
        yield Buffer.from('cd');
      })(),
    });

    await expect(storage.get('assets/abc')).resolves.toEqual(Buffer.from('abcd'));
  });

  it('maps NoSuchKey to null instead of throwing', async () => {
    const { storage, client } = makeStorage();
    client.enqueueError(notFound('NoSuchKey'));
    await expect(storage.get('assets/missing')).resolves.toBeNull();
  });

  it('maps an HTTP 404 (S3-compatible providers) to null', async () => {
    const { storage, client } = makeStorage();
    client.enqueueError(
      Object.assign(new Error('Not Found'), { $metadata: { httpStatusCode: 404 } }),
    );
    await expect(storage.get('assets/missing')).resolves.toBeNull();
  });

  it('rethrows real failures', async () => {
    const { storage, client } = makeStorage();
    client.enqueueError(new Error('AccessDenied'));
    await expect(storage.get('assets/denied')).rejects.toThrow('AccessDenied');
  });
});

describe('S3Storage — delete', () => {
  it('sends DeleteObjectCommand for the key', async () => {
    const { storage, client } = makeStorage();
    client.enqueue({});
    await storage.delete('assets/abc');

    expect(client.calls[0]!.command).toBeInstanceOf(DeleteObjectCommand);
    expect(client.calls[0]!.command.input).toMatchObject({
      Bucket: 'tg-assets-test',
      Key: 'assets/abc',
    });
  });

  it('is idempotent: deleting a missing key does not throw', async () => {
    const { storage, client } = makeStorage();
    client.enqueueError(notFound('NoSuchKey'));
    await expect(storage.delete('assets/gone')).resolves.toBeUndefined();
  });

  it('rethrows non-404 failures', async () => {
    const { storage, client } = makeStorage();
    client.enqueueError(new Error('SlowDown'));
    await expect(storage.delete('assets/abc')).rejects.toThrow('SlowDown');
  });
});

describe('S3Storage — health', () => {
  it('is true when HeadBucket succeeds', async () => {
    const { storage, client } = makeStorage();
    client.enqueue({});
    await expect(storage.health()).resolves.toBe(true);
    expect(client.calls[0]!.command).toBeInstanceOf(HeadBucketCommand);
    expect(client.calls[0]!.command.input).toMatchObject({ Bucket: 'tg-assets-test' });
  });

  it('is false when HeadBucket throws (never throws itself)', async () => {
    const { storage, client } = makeStorage();
    client.enqueueError(new Error('ECONNREFUSED'));
    await expect(storage.health()).resolves.toBe(false);
  });
});

describe('S3Storage — publicUrl (§9.1)', () => {
  it('prefers CDN_BASE_URL, trimming a trailing slash', () => {
    const { storage } = makeStorage({ cdnBaseUrl: 'https://cdn.example.com/' });
    expect(storage.publicUrl('templates/abc/versions/1/thumbnail.webp')).toBe(
      'https://cdn.example.com/templates/abc/versions/1/thumbnail.webp',
    );
  });

  it('falls back to the endpoint in path-style mode (MinIO)', () => {
    const { storage } = makeStorage({
      endpoint: 'http://minio:9000/',
      forcePathStyle: true,
    });
    expect(storage.publicUrl('assets/abc')).toBe('http://minio:9000/tg-assets-test/assets/abc');
  });

  it('falls back to the endpoint in virtual-hosted-style mode (R2/S3)', () => {
    const { storage } = makeStorage({
      endpoint: 'https://account.r2.cloudflarestorage.com',
      forcePathStyle: false,
    });
    expect(storage.publicUrl('assets/abc')).toBe(
      'https://tg-assets-test.account.r2.cloudflarestorage.com/assets/abc',
    );
  });

  it('falls back to the AWS regional endpoint when neither is set', () => {
    const { storage } = makeStorage();
    expect(storage.publicUrl('assets/abc')).toBe(
      'https://tg-assets-test.s3.eu-west-1.amazonaws.com/assets/abc',
    );
  });
});

describe('createStorage — driver selection', () => {
  it('keeps fs as the default', () => {
    const storage = createStorage('fs', './var/test-storage', 'http://127.0.0.1:3000/assets');
    expect(storage.kind).toBe('fs');
  });

  it('builds an S3 driver from config', () => {
    const client = new FakeS3Client();
    const storage = createStorage('s3', './var/test-storage', 'http://x', {
      s3: CONFIG,
      s3Client: client,
    });
    expect(storage.kind).toBe('s3');
    expect(storage).toBeInstanceOf(S3Storage);
  });

  it('fails loudly when STORAGE_DRIVER=s3 has no S3 configuration', () => {
    expect(() => createStorage('s3', './var/test-storage', 'http://x')).toThrow(/S3_BUCKET/);
  });

  it('rejects an empty bucket', () => {
    expect(() => new S3Storage({ ...CONFIG, bucket: '  ' })).toThrow(/S3_BUCKET/);
  });
});
