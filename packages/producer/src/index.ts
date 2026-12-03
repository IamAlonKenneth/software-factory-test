import { resolveTransport, validateInput, planPublish } from './client.js';
import { deriveIdempotencyKey } from './idempotency.js';
import { sendPublish } from './client.js';
import type { PublishOptions, PublishPlan, PublishResult, TemplateInput } from './types.js';

export { GalleryError, UsageError, fixForCode, codeFromStatus } from './errors.js';
export type { GalleryErrorCode, GalleryErrorInit } from './errors.js';
export type {
  PublishOptions,
  PublishPlan,
  PublishRequestBody,
  PublishResult,
  TemplateInput,
  TemplateStatus,
  TemplateVariable,
} from './types.js';
export { contentHash, deriveIdempotencyKey, isContentHashKey, newIdempotencyKey } from './idempotency.js';
export {
  extractTitle,
  normalizeBaseUrl,
  planPublish,
  resolveApiKey,
  resolveBaseUrl,
  resolveSubject,
  validateInput,
} from './client.js';

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Publish one template. This is the whole point of the package (§13.4, O1):
 *
 * ```ts
 * await publishTemplate({ slug, name, html, sourceAgent: 'lifecycle-bot' });
 * ```
 *
 * The `Idempotency-Key` is the sha256 of `html + "\n" + subject` (D4), so
 * re-running the identical call returns `replayed: true` with the same
 * version instead of creating a duplicate. Retries reuse that key.
 *
 * With `dryRun: true` nothing is sent and the exact request is returned.
 */
export function publishTemplate(
  input: TemplateInput,
  options: PublishOptions & { dryRun: true },
): Promise<PublishPlan>;
export function publishTemplate(input: TemplateInput, options?: PublishOptions): Promise<PublishResult>;
export async function publishTemplate(
  input: TemplateInput,
  options: PublishOptions = {},
): Promise<PublishResult | PublishPlan> {
  const env = options.env ?? process.env;
  if (options.dryRun) return planPublish(input, options, env);
  const body = validateInput(input);
  const transport = resolveTransport(options, env);
  const idempotencyKey =
    options.idempotencyKey ?? deriveIdempotencyKey({ html: body.html, subject: body.subject });
  return sendPublish(body, idempotencyKey, transport);
}

/**
 * Publish several templates **sequentially**, one at a time with a small delay,
 * so a batch from one agent can never open unbounded concurrent connections to
 * the API. A failure is captured as a `rejected` settled result and the batch
 * continues (§13.4).
 */
export function publishMany(
  inputs: TemplateInput[],
  options: PublishOptions & { dryRun: true },
): Promise<PromiseSettledResult<PublishPlan>[]>;
export function publishMany(
  inputs: TemplateInput[],
  options?: PublishOptions,
): Promise<PromiseSettledResult<PublishResult>[]>;
export async function publishMany(
  inputs: TemplateInput[],
  options: PublishOptions = {},
): Promise<PromiseSettledResult<PublishResult | PublishPlan>[]> {
  const betweenMs = options.betweenMs ?? 150;
  const sleep = options.sleep ?? defaultSleep;
  const results: PromiseSettledResult<PublishResult | PublishPlan>[] = [];
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index];
    if (!input) continue;
    try {
      results.push({ status: 'fulfilled', value: await publishTemplate(input, options) });
    } catch (reason) {
      results.push({ status: 'rejected', reason });
    }
    if (!options.dryRun && index < inputs.length - 1) await sleep(betweenMs);
  }
  return results;
}
