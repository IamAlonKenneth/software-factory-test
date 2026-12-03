import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';

/**
 * H2 — address pinning for the §8.3 image proxy.
 *
 * The audit found a DNS-rebinding TOCTOU: the guard resolved a hostname and
 * threw the answer away, then `fetch()` resolved the same name *again* and
 * connected to whatever that second answer was. A 0-TTL attacker domain could
 * therefore pass validation on a public address and connect to loopback.
 *
 * The fix is to never let the socket layer resolve a name: the guard returns the
 * validated address, and this module dials that address through Node's `lookup`
 * hook (which bypasses the system resolver). `Host` and TLS SNI stay the original
 * hostname, so virtual hosting still works.
 */

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address?: string | Array<{ address: string; family: number }>,
  family?: number,
) => void;

function noValidatedAddress(hostname: string): NodeJS.ErrnoException {
  const error = new Error(`No validated address to connect to for ${hostname}`) as NodeJS.ErrnoException;
  error.code = 'EAI_NONAME';
  return error;
}

/**
 * A `lookup` hook that never consults DNS: it always answers with the address the
 * guard validated, so the fetch layer receives an IP, not a hostname. Node calls
 * this with the request hostname; the argument is deliberately ignored.
 */
export function createPinnedLookup(pinned: readonly PinnedAddress[]) {
  const addresses = pinned.map((entry) => ({ address: entry.address, family: entry.family }));
  return function pinnedLookup(hostname: string, options: unknown, callback?: LookupCallback): void {
    let done = callback;
    let lookupOptions: { all?: boolean } = {};
    if (typeof options === 'function') {
      done = options as LookupCallback;
    } else if (options && typeof options === 'object') {
      lookupOptions = options as { all?: boolean };
    }
    if (!done) return;

    if (addresses.length === 0) {
      process.nextTick(done, noValidatedAddress(hostname));
      return;
    }
    if (lookupOptions.all) {
      process.nextTick(done, null, addresses);
      return;
    }
    const first = addresses[0]!;
    process.nextTick(done, null, first.address, first.family);
  };
}

function requestHeaders(init: RequestInit, target: URL): Record<string, string> {
  const headers: Record<string, string> = {};
  const source = new Headers(init.headers as ConstructorParameters<typeof Headers>[0]);
  source.set('host', target.host);
  for (const [name, value] of source.entries()) headers[name] = value;
  return headers;
}

/**
 * `fetch`-shaped request that connects only to `pinned`. Returns a real
 * `Response`, so the proxy's redirect/timeout/size logic is unchanged.
 *
 * Throws when `pinned` is empty: an unvalidated host must never be connected to.
 */
export async function pinnedFetch(
  url: string,
  init: RequestInit,
  pinned: readonly PinnedAddress[],
): Promise<Response> {
  const target = new URL(url);
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error(`Refusing to connect with protocol ${target.protocol}`);
  }
  if (pinned.length === 0) throw noValidatedAddress(target.hostname);

  const secure = target.protocol === 'https:';
  // URL.hostname keeps the brackets for IPv6 literals; node:net wants them off.
  const hostname = target.hostname.replace(/^\[|\]$/g, '');
  const transport = secure ? https : http;

  const request = transport.request({
    hostname,
    port: target.port ? Number(target.port) : secure ? 443 : 80,
    path: `${target.pathname}${target.search}`,
    method: init.method ?? 'GET',
    headers: requestHeaders(init, target),
    // The only address this request may dial. No second resolution can happen.
    lookup: createPinnedLookup(pinned) as unknown as http.RequestOptions['lookup'],
    servername: secure && isIP(hostname) === 0 ? hostname : undefined,
    signal: init.signal ?? undefined,
  });

  const incoming = await new Promise<http.IncomingMessage>((resolve, reject) => {
    request.once('response', resolve);
    request.once('error', reject);
    request.end();
  });

  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, value);
    }
  }

  const body = Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>;
  return new Response(body, { status: incoming.statusCode ?? 502, headers });
}
