import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/app.js';

const VALID = {
  ADMIN_PASSWORD: 'test-admin-password',
  SESSION_SECRET: 'test-session-secret-not-for-production',
  WEB_BASE_URL: 'https://gallery.example.com',
};

describe('loadConfig — credentials fail closed (H2 / ADR 0003 D3)', () => {
  it('accepts unique values of at least 12 characters in every environment', () => {
    const config = loadConfig({ ...VALID, NODE_ENV: 'development' });
    expect(config.adminPassword).toBe(VALID.ADMIN_PASSWORD);
    expect(config.sessionSecret).toBe(VALID.SESSION_SECRET);
    expect(config.isProduction).toBe(false);

    const production = loadConfig({ ...VALID, NODE_ENV: 'production' });
    expect(production.isProduction).toBe(true);
    expect(production.adminPassword).toBe(VALID.ADMIN_PASSWORD);
  });

  it('refuses to start when ADMIN_PASSWORD is missing and names it', () => {
    expect(() => loadConfig({ SESSION_SECRET: VALID.SESSION_SECRET })).toThrow(/ADMIN_PASSWORD/);
  });

  it('refuses to start when SESSION_SECRET is missing and names it', () => {
    expect(() => loadConfig({ ADMIN_PASSWORD: VALID.ADMIN_PASSWORD })).toThrow(/SESSION_SECRET/);
  });

  it('refuses empty and short values', () => {
    expect(() => loadConfig({ ...VALID, ADMIN_PASSWORD: '   ' })).toThrow(/ADMIN_PASSWORD/);
    expect(() => loadConfig({ ...VALID, SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET/);
  });

  it('refuses the published default password in production too', () => {
    expect(() =>
      loadConfig({
        ...VALID,
        NODE_ENV: 'production',
        ADMIN_PASSWORD: 'admin-dev-password',
      }),
    ).toThrow(/ADMIN_PASSWORD/);
  });

  it('refuses the published default session secret', () => {
    expect(() =>
      loadConfig({
        ...VALID,
        SESSION_SECRET: 'dev-only-session-secret-change-me-please',
      }),
    ).toThrow(/SESSION_SECRET/);
  });
});

describe('loadConfig — S3 storage and worker settings', () => {
  it('leaves s3 null when no S3/CDN variable is set and keeps fs the default', () => {
    const config = loadConfig({ ...VALID });
    expect(config.storageDriver).toBe('fs');
    expect(config.s3).toBeNull();
    expect(config.cdnBaseUrl).toBeNull();
  });

  it('reads S3_* into the driver configuration and selects s3', () => {
    const config = loadConfig({
      ...VALID,
      STORAGE_DRIVER: 's3',
      S3_REGION: 'eu-central-1',
      S3_BUCKET: 'tg-assets-prod',
      S3_ENDPOINT: 'https://minio.internal:9000/',
      S3_ACCESS_KEY_ID: 'key-id',
      S3_SECRET_ACCESS_KEY: 'secret-value',
      S3_FORCE_PATH_STYLE: 'true',
      CDN_BASE_URL: 'https://cdn.example.com',
    });
    expect(config.storageDriver).toBe('s3');
    expect(config.s3).toEqual({
      region: 'eu-central-1',
      bucket: 'tg-assets-prod',
      endpoint: 'https://minio.internal:9000/',
      accessKeyId: 'key-id',
      secretAccessKey: 'secret-value',
      forcePathStyle: true,
      cdnBaseUrl: 'https://cdn.example.com',
    });
    expect(config.cdnBaseUrl).toBe('https://cdn.example.com');
  });

  it('defaults the region and path style for MinIO-style setups', () => {
    const config = loadConfig({
      ...VALID,
      S3_BUCKET: 'tg-assets-dev',
      S3_ENDPOINT: 'http://127.0.0.1:9000',
    });
    expect(config.s3?.region).toBe('us-east-1');
    expect(config.s3?.forcePathStyle).toBe(false);
  });

  it('parses WORKER_POLL_MS with a sane default', () => {
    expect(loadConfig({ ...VALID }).workerPollMs).toBe(2000);
    expect(loadConfig({ ...VALID, WORKER_POLL_MS: '250' }).workerPollMs).toBe(250);
    expect(loadConfig({ ...VALID, WORKER_POLL_MS: 'nope' }).workerPollMs).toBe(2000);
    expect(loadConfig({ ...VALID, WORKER_POLL_MS: '0' }).workerPollMs).toBe(2000);
  });

  it('treats THUMBNAILS as on only for the literal "on"', () => {
    expect(loadConfig({ ...VALID }).thumbnails).toBe('off');
    expect(loadConfig({ ...VALID, THUMBNAILS: 'ON' }).thumbnails).toBe('off');
    expect(loadConfig({ ...VALID, THUMBNAILS: 'on' }).thumbnails).toBe('on');
  });
});

describe('loadConfig — image proxy policy (ADR 0004 D1)', () => {
  it('allows plain http only with the explicit dev opt-in', () => {
    expect(loadConfig({ ...VALID, NODE_ENV: 'development' }).allowInsecureProxy).toBe(false);
    expect(
      loadConfig({ ...VALID, NODE_ENV: 'development', ALLOW_INSECURE_PROXY: 'true' })
        .allowInsecureProxy,
    ).toBe(true);
    expect(
      loadConfig({ ...VALID, NODE_ENV: 'test', ALLOW_INSECURE_PROXY: 'true' }).allowInsecureProxy,
    ).toBe(true);
  });

  it('ignores the opt-in in production', () => {
    expect(
      loadConfig({ ...VALID, NODE_ENV: 'production', ALLOW_INSECURE_PROXY: 'true' })
        .allowInsecureProxy,
    ).toBe(false);
  });
});

describe('loadConfig — proxy limits and trusted proxy (M1/M2)', () => {
  it('defaults every limit and keeps TRUST_PROXY off', () => {
    const config = loadConfig({ ...VALID });
    expect(config.trustProxy).toBe(false);
    expect(config.proxyRateLimitPerMinute).toBe(60);
    expect(config.proxyMaxConcurrency).toBe(8);
    expect(config.proxyMemoMaxEntries).toBe(500);
    expect(config.proxyMemoTtlMs).toBe(300_000);
    expect(config.proxyCacheWritesPerMinute).toBe(60);
    expect(config.loginGlobalLimit).toBe(50);
  });

  it('reads TRUST_PROXY only for the literal "true"', () => {
    expect(loadConfig({ ...VALID, TRUST_PROXY: 'true' }).trustProxy).toBe(true);
    expect(loadConfig({ ...VALID, TRUST_PROXY: 'TRUE' }).trustProxy).toBe(false);
    expect(loadConfig({ ...VALID, TRUST_PROXY: '1' }).trustProxy).toBe(false);
  });

  it('reads the limit overrides and ignores junk/zero', () => {
    const config = loadConfig({
      ...VALID,
      PROXY_RATE_LIMIT_PER_MINUTE: '5',
      PROXY_MAX_CONCURRENCY: '2',
      PROXY_MEMO_MAX_ENTRIES: '10',
      PROXY_MEMO_TTL_MS: '1000',
      PROXY_CACHE_WRITES_PER_MINUTE: '3',
      LOGIN_GLOBAL_LIMIT_FAILURES: '7',
    });
    expect(config.proxyRateLimitPerMinute).toBe(5);
    expect(config.proxyMaxConcurrency).toBe(2);
    expect(config.proxyMemoMaxEntries).toBe(10);
    expect(config.proxyMemoTtlMs).toBe(1000);
    expect(config.proxyCacheWritesPerMinute).toBe(3);
    expect(config.loginGlobalLimit).toBe(7);

    const junk = loadConfig({ ...VALID, PROXY_MAX_CONCURRENCY: 'nope', PROXY_RATE_LIMIT_PER_MINUTE: '0' });
    expect(junk.proxyMaxConcurrency).toBe(8);
    expect(junk.proxyRateLimitPerMinute).toBe(60);
  });
});

describe('loadConfig — WEB_BASE_URL for template page URLs (P3-BUG-5)', () => {
  it('defaults to the Vite dev server outside production', () => {
    expect(loadConfig({ ...VALID, WEB_BASE_URL: undefined }).webBaseUrl).toBe(
      'http://127.0.0.1:5173',
    );
  });

  it('is required in production', () => {
    expect(() =>
      loadConfig({ ...VALID, WEB_BASE_URL: undefined, NODE_ENV: 'production' }),
    ).toThrow(/WEB_BASE_URL/);
  });

  it('strips trailing slashes so `<origin>/t/<slug>` never doubles one', () => {
    expect(
      loadConfig({ ...VALID, WEB_BASE_URL: 'https://gallery.example.com/' }).webBaseUrl,
    ).toBe('https://gallery.example.com');
  });

  it('refuses a relative or non-http(s) value', () => {
    expect(() => loadConfig({ ...VALID, WEB_BASE_URL: 'gallery.example.com' })).toThrow(
      /WEB_BASE_URL/,
    );
    expect(() => loadConfig({ ...VALID, WEB_BASE_URL: 'ftp://gallery.example.com' })).toThrow(
      /WEB_BASE_URL/,
    );
  });
});
