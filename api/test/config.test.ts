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
