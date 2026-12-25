import type { VercelResponse } from '../api/index.js';

// Error body and security headers, adapted from the timmo-hrm-backend standard.
//
// errorBody produces an RFC 7807-style { type, message } shape. It also keeps the
// legacy `error` field so existing clients that read `error` keep working while
// callers migrate to `type`/`message`. `type` is a stable, machine-readable slug
// (e.g. "/request/rate-limit"); `message` is human-readable and never leaks internals.
export const errorBody = (type: string, message: string, extra?: Record<string, unknown>) => ({
  type,
  message,
  error: message,
  ...extra,
});

// Hardening headers applied to every API response (JSON and the image endpoint).
// The strict CSP is safe here because these responses are data, never rendered documents.
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

// Maps an HTTP status to a stable, machine-readable error `type` slug, so every
// error response shares one taxonomy without each call site inventing a string.
export const typeForStatus = (status: number): string => {
  switch (status) {
    case 400: return '/request/invalid';
    case 401: return '/request/unauthorized';
    case 403: return '/request/forbidden';
    case 404: return '/request/not-found';
    case 405: return '/request/method-not-allowed';
    case 409: return '/request/conflict';
    case 413: return '/request/payload-too-large';
    case 415: return '/request/unsupported-media-type';
    case 429: return '/request/rate-limit';
    case 503: return '/service/unavailable';
    default: return status >= 500 ? '/service/error' : '/request/error';
  }
};

// `reason` is what a page translates; `message` stays for scripts and logs.
export const refuse = (
  res: VercelResponse,
  status: number,
  message: string,
  reason?: string,
  extra?: Record<string, unknown>,
) => res.status(status).json(errorBody(typeForStatus(status), message, reason ? { reason, ...extra } : extra));
