#!/usr/bin/env node
/**
 * `template-gallery` — the CLI an agent (or its author) uses to publish in one
 * command. Argument parsing is hand-rolled: the package has zero runtime
 * dependencies outside `node:` builtins.
 *
 * Exit codes (§13.4 / card P3-C):
 *   0  published or replayed
 *   1  refused by the API (4xx/5xx after retries, network failure)
 *   2  usage or validation error (bad flags, unreadable file, missing config)
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { GalleryError, UsageError } from './errors.js';
import { planPublish, resolveSubject, validateInput } from './client.js';
import { newIdempotencyKey } from './idempotency.js';
import { publishTemplate } from './index.js';
import type { PublishOptions, TemplateInput, TemplateStatus } from './types.js';

const VERSION = '1.0.0';

const USAGE = `template-gallery — publish email templates to Template Gallery

Usage:
  template-gallery publish --file <path|-> --slug <slug> --agent <name> [options]
  template-gallery --help | --version

Required:
  --file <path>        Template HTML ("-" reads stdin)
  --slug <slug>        Stable slug, reused across versions
  --agent <name>       Producing agent identity (source_agent)

Optional:
  --name <name>        Display name (default: derived from the slug)
  --subject <text>     Subject line (default: the file's <title>, then --name)
  --preheader <text>   Inbox preheader
  --category <text>    Single free-text category
  --tag <tag>          Repeatable; each occurrence adds one tag
  --status <s>         draft | active (v1 publish always creates draft)
  --description <text> Short description
  --url <baseUrl>      API base URL (default: $GALLERY_API_URL, else https://gallery.example.com/api/v1)
  --api-key <key>      API key (default: $GALLERY_API_KEY) — prefer the env var; it leaks into shell history
  --new-idempotency    Force a new version even if the content is unchanged
  --timeout-ms <n>     Per-attempt timeout (default 10000)
  --retries <n>        Total attempts (default 3)
  --dry-run            Print the exact JSON body and idempotency key; send nothing
  --json               Print one JSON object on stdout (for agents)
  -h, --help           Show this help
  -V, --version        Show the version
`;

interface Flags {
  file?: string;
  slug?: string;
  name?: string;
  agent?: string;
  subject?: string;
  preheader?: string;
  description?: string;
  category?: string;
  tags: string[];
  status?: string;
  url?: string;
  apiKey?: string;
  timeoutMs?: string;
  retries?: string;
  dryRun: boolean;
  json: boolean;
  newIdempotency: boolean;
  help: boolean;
  version: boolean;
}

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Injection point for tests; defaults to the real filesystem / stdin. */
  readFile?: (path: string) => string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const VALUE_FLAGS = new Set([
  'file',
  'slug',
  'name',
  'agent',
  'subject',
  'preheader',
  'description',
  'category',
  'tag',
  'status',
  'url',
  'api-key',
  'timeout-ms',
  'retries',
]);

const BOOLEAN_FLAGS = new Set([
  'dry-run',
  'json',
  'new-idempotency',
  'help',
  'version',
]);

function setValue(flags: Flags, name: string, value: string): void {
  switch (name) {
    case 'file':
      flags.file = value;
      return;
    case 'slug':
      flags.slug = value;
      return;
    case 'name':
      flags.name = value;
      return;
    case 'agent':
      flags.agent = value;
      return;
    case 'subject':
      flags.subject = value;
      return;
    case 'preheader':
      flags.preheader = value;
      return;
    case 'description':
      flags.description = value;
      return;
    case 'category':
      flags.category = value;
      return;
    case 'tag':
      flags.tags.push(value);
      return;
    case 'status':
      flags.status = value;
      return;
    case 'url':
      flags.url = value;
      return;
    case 'api-key':
      flags.apiKey = value;
      return;
    case 'timeout-ms':
      flags.timeoutMs = value;
      return;
    case 'retries':
      flags.retries = value;
      return;
    default:
      throw new UsageError(`Unknown option '--${name}'.`, 'run `template-gallery --help`');
  }
}

function setBoolean(flags: Flags, name: string): void {
  switch (name) {
    case 'dry-run':
      flags.dryRun = true;
      return;
    case 'json':
      flags.json = true;
      return;
    case 'new-idempotency':
      flags.newIdempotency = true;
      return;
    case 'help':
      flags.help = true;
      return;
    case 'version':
      flags.version = true;
      return;
    default:
      throw new UsageError(`Unknown option '--${name}'.`, 'run `template-gallery --help`');
  }
}

/** Parse argv (optionally after the `publish` command). Throws UsageError. */
export function parseFlags(argv: string[]): Flags {
  const flags: Flags = {
    tags: [],
    dryRun: false,
    json: false,
    newIdempotency: false,
    help: false,
    version: false,
  };
  let index = 0;
  if (argv[0] === 'publish') index = 1;
  for (; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) continue;
    if (token === '-h') {
      flags.help = true;
      continue;
    }
    if (token === '-V') {
      flags.version = true;
      continue;
    }
    if (token === '-') {
      throw new UsageError("Expected a flag, got '-'. Use `--file -` to read stdin.");
    }
    if (!token.startsWith('--')) {
      throw new UsageError(`Unexpected argument '${token}'.`, 'run `template-gallery --help`');
    }
    const body = token.slice(2);
    const equals = body.indexOf('=');
    const name = equals === -1 ? body : body.slice(0, equals);
    const inlineValue = equals === -1 ? undefined : body.slice(equals + 1);
    if (BOOLEAN_FLAGS.has(name)) {
      if (inlineValue !== undefined) {
        throw new UsageError(`Option '--${name}' does not take a value.`);
      }
      setBoolean(flags, name);
      continue;
    }
    if (!VALUE_FLAGS.has(name)) {
      throw new UsageError(`Unknown option '--${name}'.`, 'run `template-gallery --help`');
    }
    if (inlineValue !== undefined) {
      setValue(flags, name, inlineValue);
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined) throw new UsageError(`Option '--${name}' needs a value.`);
    setValue(flags, name, next);
    index += 1;
  }
  return flags;
}

/** `welcome-email` → `Welcome Email` when `--name` is omitted. */
export function nameFromSlug(slug: string): string {
  const words = slug.split('-').filter(Boolean);
  if (words.length === 0) return slug;
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

function parsePositiveInt(raw: string | undefined, flag: string, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new UsageError(`--${flag} must be a positive integer (got ${JSON.stringify(raw)}).`);
  }
  return parsed;
}

function exitCodeFor(error: GalleryError): number {
  if (error.code === 'validation_error' || error.code === 'missing_config') return 2;
  return 1;
}

function reportError(error: unknown, flags: Flags, io: CliIo): number {
  if (error instanceof GalleryError) {
    const code = exitCodeFor(error);
    if (flags.json) {
      io.stderr(`${JSON.stringify({ ok: false, error: error.toJSON() })}\n`);
      return code;
    }
    io.stderr(`error (${error.code}${error.status === null ? '' : ` ${error.status}`}): ${error.message}\n`);
    if (error.fix) io.stderr(`hint: ${error.fix}\n`);
    if (error.requestId) io.stderr(`request-id: ${error.requestId}\n`);
    return code;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (flags.json) {
    io.stderr(`${JSON.stringify({ ok: false, error: { code: 'internal', message } })}\n`);
    return 1;
  }
  io.stderr(`error: ${message}\n`);
  return 1;
}

function defaultReadFile(path: string): string {
  return path === '-' ? readFileSync(0, 'utf8') : readFileSync(path, 'utf8');
}

async function runPublish(flags: Flags, io: CliIo): Promise<number> {
  const missing: string[] = [];
  if (!flags.file) missing.push('--file');
  if (!flags.slug) missing.push('--slug');
  if (!flags.agent) missing.push('--agent');
  if (missing.length > 0) {
    throw new UsageError(`Missing required option${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`, 'run `template-gallery --help`');
  }

  const readFile = io.readFile ?? defaultReadFile;
  let html: string;
  try {
    html = readFile(flags.file as string);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new UsageError(`Could not read ${flags.file === '-' ? 'stdin' : `'${flags.file}'`}: ${cause}`, 'check --file (or pipe HTML and pass `--file -`)');
  }
  if (html.trim() === '') {
    throw new UsageError('The HTML file is empty.', 'publish a file with at least one non-whitespace character');
  }

  const slug = flags.slug as string;
  const name = flags.name ?? nameFromSlug(slug);
  const input: TemplateInput = {
    slug,
    name,
    html,
    sourceAgent: flags.agent as string,
  };
  if (flags.subject !== undefined) input.subject = flags.subject;
  if (flags.preheader !== undefined) input.preheader = flags.preheader;
  if (flags.description !== undefined) input.description = flags.description;
  if (flags.category !== undefined) input.category = flags.category;
  if (flags.tags.length > 0) input.tags = flags.tags;
  if (flags.status !== undefined) {
    if (flags.status !== 'draft' && flags.status !== 'active') {
      throw new UsageError(`Invalid --status ${JSON.stringify(flags.status)}: use 'draft' or 'active'.`);
    }
    input.status = flags.status as TemplateStatus;
  }

  // Validate locally before anything else so a bad payload fails with exit 2
  // and never reaches the network.
  validateInput(input);
  if (input.status === 'active') {
    io.stderr('note: v1 publish always creates a draft; --status is validated but not sent (spec §15).\n');
  }

  const options: PublishOptions = {
    retries: parsePositiveInt(flags.retries, 'retries', 3),
    timeoutMs: parsePositiveInt(flags.timeoutMs, 'timeout-ms', 10_000),
    betweenMs: undefined,
  };
  if (flags.url !== undefined) options.baseUrl = flags.url;
  if (flags.apiKey !== undefined) options.apiKey = flags.apiKey;
  if (flags.newIdempotency) options.idempotencyKey = newIdempotencyKey();
  if (io.env !== undefined) options.env = io.env;
  if (io.fetchImpl !== undefined) options.fetchImpl = io.fetchImpl;
  if (io.sleep !== undefined) options.sleep = io.sleep;

  if (flags.dryRun) {
    const plan = planPublish(input, { ...options, dryRun: true }, io.env ?? process.env);
    if (flags.json) {
      io.stdout(`${JSON.stringify(plan)}\n`);
    } else {
      io.stdout(`dry run — nothing sent\nPOST ${plan.url}\nIdempotency-Key: ${plan.idempotencyKey}\n\n`);
      io.stdout(`${JSON.stringify(plan.body, null, 2)}\n`);
    }
    return 0;
  }

  const result = await publishTemplate(input, options);
  if (flags.json) {
    io.stdout(`${JSON.stringify(result)}\n`);
  } else if (result.replayed) {
    io.stdout(`replayed ${result.slug} v${result.version} — unchanged content, no new version\n`);
    io.stdout(`  ${result.url}\n`);
  } else {
    io.stdout(`published ${result.slug} v${result.version}\n`);
    io.stdout(`  ${result.url}\n`);
    io.stdout(`  id ${result.templateId}  content ${result.contentHash.slice(0, 12)}…\n`);
  }
  return 0;
}

export async function runCli(argv: string[], io: Partial<CliIo> = {}): Promise<number> {
  const resolved: CliIo = {
    stdout: io.stdout ?? ((text) => process.stdout.write(text)),
    stderr: io.stderr ?? ((text) => process.stderr.write(text)),
    ...(io.readFile ? { readFile: io.readFile } : {}),
    ...(io.env ? { env: io.env } : {}),
    ...(io.fetchImpl ? { fetchImpl: io.fetchImpl } : {}),
    ...(io.sleep ? { sleep: io.sleep } : {}),
  };
  let flags: Flags = {
    tags: [],
    dryRun: false,
    json: false,
    newIdempotency: false,
    help: false,
    version: false,
  };
  try {
    flags = parseFlags(argv);
    if (flags.help) {
      resolved.stdout(USAGE);
      return 0;
    }
    if (flags.version) {
      resolved.stdout(`${VERSION}\n`);
      return 0;
    }
    if (argv[0] !== 'publish') {
      throw new UsageError(
        argv.length === 0 ? 'No command given.' : `Unknown command '${argv[0]}'.`,
        'run `template-gallery publish --help`',
      );
    }
    return await runPublish(flags, resolved);
  } catch (error) {
    return reportError(error, flags, resolved);
  }
}

const isEntry =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

export { resolveSubject };
