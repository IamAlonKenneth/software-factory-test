export type ErrorCode =
  | 'invalid_request'
  | 'missing_idempotency_key'
  | 'unauthenticated'
  | 'invalid_api_key'
  | 'forbidden'
  | 'not_found'
  | 'method_not_allowed'
  | 'conflict'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'rate_limited'
  | 'bad_gateway'
  | 'gateway_timeout'
  | 'not_implemented'
  | 'internal'
  | 'service_unavailable';

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    request_id: string;
    details?: Record<string, unknown>;
  };
}

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function errorEnvelope(
  code: ErrorCode,
  message: string,
  requestId: string,
  details?: Record<string, unknown>,
): ErrorEnvelope {
  const error: ErrorEnvelope['error'] = { code, message, request_id: requestId };
  if (details && Object.keys(details).length > 0) error.details = details;
  return { error };
}

/**
 * P3-BUG-3: a misconfiguration must read like a message, not a crash. The
 * entrypoints print this to stderr and exit 1; no stack frame ever reaches the
 * operator, and the message itself is the actionable part.
 */
export function formatStartupError(error: unknown): string {
  return `Error: ${error instanceof Error ? error.message : String(error)}`;
}
