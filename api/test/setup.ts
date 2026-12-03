import { DEFAULT_TEST_DATABASE_URL, provisionTestDatabase, resolveTestDsn } from './testDb.js';

// Test defaults run before any test module is imported. dotenv never overrides
// existing process.env values, so these win over the repo .env for the test run.
process.env.ADMIN_PASSWORD = 'test-admin-password';
process.env.SESSION_SECRET = 'test-session-secret-not-for-production';
process.env.STORAGE_DRIVER = 'fs';
process.env.STORAGE_DIR = './var/test-storage';
process.env.PUBLIC_BASE_URL = 'http://127.0.0.1:3000/media';
// P3-BUG-5: template page URLs come from the web origin, never PUBLIC_BASE_URL.
process.env.WEB_BASE_URL = 'http://127.0.0.1:5173';
// Tests never render: no Chromium on this host, and the worker tests inject
// their own renderer. Keeping it off also documents the API's default gate.
process.env.THUMBNAILS = 'off';
process.env.APP_VERSION = '1.0.0';

// Validate the isolation guard before any connection is opened, then point the
// application code at the dedicated test database. Tests truncate this DSN.
const resolved = resolveTestDsn();
process.env.TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL?.trim() || DEFAULT_TEST_DATABASE_URL;
process.env.DATABASE_URL = resolved.testUrl;

await provisionTestDatabase(resolved);
