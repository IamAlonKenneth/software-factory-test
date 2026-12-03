import { isIP } from 'node:net';

/**
 * M2 — who is the client, when the API sits behind Caddy?
 *
 * Without this, every login arrives from the proxy's address, so one anonymous
 * attacker can burn the single shared bucket and lock the admin out for 15
 * minutes. `TRUST_PROXY` (default false) opts in to reading the proxy-supplied
 * header; stays off locally so a client cannot spoof its own address.
 *
 * The API trusts exactly one hop (Caddy), and Caddy has no `trusted_proxies`, so
 * it *replaces* a client-supplied `X-Forwarded-For` instead of appending to it.
 * The right-most hop is therefore the address Caddy observed.
 */

/** Normalises an IP literal (brackets/zone stripped); null when it is not an IP. */
export function normalizeIpLiteral(raw: string): string | null {
  let value = raw.trim();
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  const zone = value.indexOf('%');
  if (zone >= 0) value = value.slice(0, zone);
  if (value.length === 0) return null;
  return isIP(value) === 0 ? null : value;
}

/**
 * The right-most hop of `X-Forwarded-For`. Anything unparsable is ignored (and
 * the caller falls back to the socket peer) so a malformed header can never
 * escape the limiter.
 */
export function forwardedClientAddress(
  header: string | string[] | undefined,
): string | null {
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (typeof raw !== 'string') return null;
  const hops = raw.split(',').map((hop) => hop.trim()).filter((hop) => hop.length > 0);
  if (hops.length === 0) return null;
  return normalizeIpLiteral(hops[hops.length - 1]!);
}

export interface ClientAddressInput {
  /** Raw `X-Forwarded-For` value. */
  forwardedFor: string | string[] | undefined;
  /** Socket peer address (Fastify's `request.ip` while `trustProxy` is unset). */
  socketAddress: string;
  /** `TRUST_PROXY` — false by default. */
  trustProxy: boolean;
}

/** The address used for rate-limit buckets and the admin-session audit trail. */
export function clientAddress(input: ClientAddressInput): string {
  const socket = normalizeIpLiteral(input.socketAddress) ?? input.socketAddress;
  if (!input.trustProxy) return socket;
  return forwardedClientAddress(input.forwardedFor) ?? socket;
}

export interface FastifyLikeRequest {
  ip: string;
  headers: Record<string, string | string[] | undefined>;
}

export function requestClientAddress(request: FastifyLikeRequest, trustProxy: boolean): string {
  return clientAddress({
    forwardedFor: request.headers['x-forwarded-for'],
    socketAddress: request.ip,
    trustProxy,
  });
}
