import { describe, expect, it } from 'vitest';
import { nameFromSlug, parseFlags, runCli } from '../src/cli.js';
import { BASE, KEY, json, okBody, stubFetch } from './helpers.js';

const HTML =
  '<!doctype html><html><head><title>Welcome aboard</title></head><body><h1>Hi</h1></body></html>';
const env = { GALLERY_API_URL: BASE, GALLERY_API_KEY: KEY };

function harness(fetchImpl: typeof fetch, files: Record<string, string> = { '-': HTML }) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (text: string) => out.push(text),
      stderr: (text: string) => err.push(text),
      readFile: (path: string) => {
        const content = files[path];
        if (content === undefined) throw new Error(`ENOENT: ${path}`);
        return content;
      },
      env,
      fetchImpl,
    },
  };
}

describe('argument parsing', () => {
  it('collects repeated --tag values and supports --flag=value', () => {
    const flags = parseFlags([
      'publish',
      '--file',
      'out.html',
      '--slug=welcome-email',
      '--agent',
      'lifecycle-bot',
      '--tag',
      'onboarding',
      '--tag',
      'signup',
      '--tag=beta',
      '--dry-run',
      '--json',
    ]);
    expect(flags.slug).toBe('welcome-email');
    expect(flags.tags).toEqual(['onboarding', 'signup', 'beta']);
    expect(flags.dryRun).toBe(true);
    expect(flags.json).toBe(true);
  });

  it('treats the command as optional and rejects unknown flags', () => {
    expect(parseFlags(['--slug', 'x']).slug).toBe('x');
    expect(() => parseFlags(['publish', '--nope'])).toThrow(/Unknown option/);
    expect(() => parseFlags(['publish', '--file'])).toThrow(/needs a value/);
  });

  it('derives a display name from the slug', () => {
    expect(nameFromSlug('welcome-email')).toBe('Welcome Email');
    expect(nameFromSlug('onboarding')).toBe('Onboarding');
  });
});

describe('template-gallery publish — dry run', () => {
  it('prints the exact body and key, and sends nothing', async () => {
    const calls: unknown[] = [];
    const fetchImpl = (async () => {
      calls.push('called');
      return json(okBody(), 201);
    }) as typeof fetch;
    const { out, io } = harness(fetchImpl);

    const code = await runCli(
      ['publish', '--file', '-', '--slug', 'welcome-email', '--agent', 'lifecycle-bot', '--dry-run', '--json'],
      io,
    );

    expect(code).toBe(0);
    expect(calls).toHaveLength(0);
    const plan = JSON.parse(out.join('')) as {
      dryRun: boolean;
      url: string;
      idempotencyKey: string;
      body: { html: string; subject: string; slug: string; tags?: string[] };
    };
    expect(plan.dryRun).toBe(true);
    expect(plan.url).toBe(`${BASE}/templates`);
    expect(plan.idempotencyKey).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.body.html).toBe(HTML);
    expect(plan.body.subject).toBe('Welcome aboard');
    expect('status' in plan.body).toBe(false);
  });

  it('prints a human dry-run with the key and body', async () => {
    const { out, io } = harness(stubFetch([() => json(okBody())]).fetchImpl);
    const code = await runCli(
      ['publish', '--file', '-', '--slug', 'welcome-email', '--agent', 'bot', '--dry-run', '--tag', 'a', '--tag', 'b'],
      io,
    );
    const text = out.join('');
    expect(code).toBe(0);
    expect(text).toContain('dry run — nothing sent');
    expect(text).toMatch(/Idempotency-Key: [0-9a-f]{64}/);
    expect(text).toContain('"tags": [\n    "a",\n    "b"\n  ]');
    expect(text).toContain('"html"');
  });
});

describe('template-gallery publish — live', () => {
  it('prints a human line and exits 0 on publish, and says replayed on replay', async () => {
    const first = harness(
      stubFetch([() => json(okBody(), 201), () => json(okBody({ replayed: true, version: 1 }), 200)])
        .fetchImpl,
    );
    const published = await runCli(
      ['publish', '--file', '-', '--slug', 'welcome-email', '--agent', 'bot'],
      first.io,
    );
    expect(published).toBe(0);
    expect(first.out.join('')).toContain('published welcome-email v1');

    const second = harness(stubFetch([() => json(okBody({ replayed: true, version: 1 }), 200)]).fetchImpl);
    const replayed = await runCli(
      ['publish', '--file', '-', '--slug', 'welcome-email', '--agent', 'bot'],
      second.io,
    );
    expect(replayed).toBe(0);
    expect(second.out.join('')).toContain('replayed welcome-email v1');
  });

  it('emits one JSON object with --json', async () => {
    const { out, io } = harness(stubFetch([() => json(okBody(), 201)]).fetchImpl);
    const code = await runCli(
      ['publish', '--file', '-', '--slug', 'welcome-email', '--agent', 'bot', '--name', 'Welcome', '--json'],
      io,
    );
    expect(code).toBe(0);
    const lines = out.join('').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      templateId: '11111111-2222-4333-8444-555555555555',
      slug: 'welcome-email',
      version: 1,
      replayed: false,
    });
  });

  it('reads stdin for --file -', async () => {
    const { io } = harness(stubFetch([() => json(okBody(), 201)]).fetchImpl, { '-': '<p>from stdin</p>' });
    const code = await runCli(['publish', '--file', '-', '--slug', 'welcome-email', '--agent', 'bot'], io);
    expect(code).toBe(0);
  });
});

describe('template-gallery exit codes', () => {
  it('exits 1 on a 401 and prints the fix hint without the key', async () => {
    const { err, io } = harness(
      stubFetch([() => json({ error: { code: 'unauthenticated', message: 'unknown key' } }, 401)]).fetchImpl,
    );
    const code = await runCli(['publish', '--file', '-', '--slug', 'welcome-email', '--agent', 'bot'], io);
    const stderr = err.join('');
    expect(code).toBe(1);
    expect(stderr).toContain('unauthenticated');
    expect(stderr).toContain('GALLERY_API_KEY');
    expect(stderr).not.toContain(KEY);
  });

  it('exits 2 on a missing --slug', async () => {
    const { err, io } = harness(stubFetch([() => json(okBody())]).fetchImpl);
    const code = await runCli(['publish', '--file', '-', '--agent', 'bot'], io);
    expect(code).toBe(2);
    expect(err.join('')).toContain('--slug');
  });

  it('exits 2 on an unknown flag and on an unreadable file', async () => {
    const one = harness(stubFetch([() => json(okBody())]).fetchImpl);
    expect(await runCli(['publish', '--wat', 'x'], one.io)).toBe(2);

    const two = harness(stubFetch([() => json(okBody())]).fetchImpl, {});
    expect(await runCli(['publish', '--file', 'missing.html', '--slug', 's', '--agent', 'a'], two.io)).toBe(2);
    expect(two.err.join('')).toContain('Could not read');
  });

  it('exits 2 when the html is empty', async () => {
    const { io } = harness(stubFetch([() => json(okBody())]).fetchImpl, { '-': '   \n ' });
    expect(await runCli(['publish', '--file', '-', '--slug', 'welcome-email', '--agent', 'bot'], io)).toBe(2);
  });

  it('exits 1 with the size hint for html over 512 KB (a refused payload, not a usage error)', async () => {
    const big = `<html><body>${'x'.repeat(600 * 1024)}</body></html>`;
    const calls: unknown[] = [];
    const fetchImpl = (async () => {
      calls.push('called');
      return json(okBody(), 201);
    }) as typeof fetch;
    const { err, io } = harness(fetchImpl, { '-': big });
    const code = await runCli(['publish', '--file', '-', '--slug', 'welcome-email', '--agent', 'bot'], io);
    expect(code).toBe(1);
    expect(err.join('')).toContain('html exceeds 512 KB');
    expect(calls).toHaveLength(0);
  });

  it('exits 2 on invalid --status and prints help/version to stdout with 0', async () => {
    const { io } = harness(stubFetch([() => json(okBody())]).fetchImpl);
    expect(
      await runCli(['publish', '--file', '-', '--slug', 'welcome-email', '--agent', 'bot', '--status', 'live'], io),
    ).toBe(2);

    const help = harness(stubFetch([() => json(okBody())]).fetchImpl);
    expect(await runCli(['--help'], help.io)).toBe(0);
    expect(help.out.join('')).toContain('template-gallery publish');

    const version = harness(stubFetch([() => json(okBody())]).fetchImpl);
    expect(await runCli(['--version'], version.io)).toBe(0);
    expect(version.out.join('')).toMatch(/^\d+\.\d+\.\d+/);
  });
});
