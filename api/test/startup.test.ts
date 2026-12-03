import { execFile } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatStartupError } from '../src/errors.js';

/**
 * P3-BUG-3: `STORAGE_DRIVER=s3` without `S3_*` must print `Error: <message>`
 * and exit 1. A Node stack trace is a bug, so the real entrypoint is spawned
 * and its output inspected — not a unit-test double for `console.error`.
 */

const TSX = path.resolve('node_modules/.bin/tsx');

function bootServer(extraEnv: NodeJS.ProcessEnv): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      TSX,
      ['src/server.ts'],
      {
        cwd: process.cwd(),
        timeout: 20000,
        env: {
          ...process.env,
          // Credentials pass, so the s3 storage check is the one that fires.
          ADMIN_PASSWORD: 'test-admin-password',
          SESSION_SECRET: 'test-session-secret-not-for-production',
          // Empty (not unset) so the repo .env cannot refill them via dotenv.
          S3_BUCKET: '',
          S3_ENDPOINT: '',
          S3_ACCESS_KEY_ID: '',
          S3_SECRET_ACCESS_KEY: '',
          CDN_BASE_URL: '',
          S3_REGION: '',
          S3_FORCE_PATH_STYLE: '',
          THUMBNAILS: 'off',
          ...extraEnv,
        },
      },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') {
          reject(error);
          return;
        }
        resolve({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
      },
    );
    child.on('error', reject);
  });
}

describe('startup misconfiguration prints a message, not a stack (P3-BUG-3)', () => {
  it('formats any error as a single Error: line with the message', () => {
    const error = new Error('STORAGE_DRIVER=s3 requires S3 configuration');
    error.stack = 'Error: boom\n    at somewhere (/app/src/app.ts:1:1)';
    expect(formatStartupError(error)).toBe('Error: STORAGE_DRIVER=s3 requires S3 configuration');
    expect(formatStartupError('plain string')).toBe('Error: plain string');
  });

  it('exits 1 with Error: <message> and no stack for STORAGE_DRIVER=s3 without S3_*', async () => {
    const result = await bootServer({ STORAGE_DRIVER: 's3' });
    const output = `${result.stdout}${result.stderr}`;

    expect(result.code, output).toBe(1);
    expect(output).toContain('Error: STORAGE_DRIVER=s3 requires S3 configuration');
    expect(output).toContain('S3_REGION, S3_BUCKET');
    // A stack frame is what P3-BUG-3 reported; none may appear.
    expect(output).not.toMatch(/\n\s+at\s/);
    expect(output).not.toContain('thumbnail worker crashed');
  }, 30000);
});
