import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/app.js';

const VALID = {
  ADMIN_PASSWORD: 'test-admin-password',
  SESSION_SECRET: 'test-session-secret-not-for-production',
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
