// Test defaults run before any test module is imported. dotenv never overrides
// existing process.env values, so these win over the repo .env for the test run.
process.env.ADMIN_PASSWORD = 'test-admin-password';
process.env.SESSION_SECRET = 'test-session-secret-not-for-production';
process.env.STORAGE_DRIVER = 'fs';
process.env.STORAGE_DIR = './var/test-storage';
process.env.PUBLIC_BASE_URL = 'http://127.0.0.1:3000/assets';
process.env.APP_VERSION = '1.0.0';
process.env.DATABASE_URL ??=
  'postgres://template_app:template_app_dev@127.0.0.1:5432/template_gallery';
