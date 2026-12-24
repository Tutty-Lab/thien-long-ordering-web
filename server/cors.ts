// CORS policy, adapted from the timmo-hrm-backend standard.
//
// Same-origin is always allowed. Cross-origin is allowed only for exact origins listed in
// the CORS_ALLOWED_ORIGINS env var (comma-separated). Credentials are allowed so a
// cross-origin storefront or admin can send the session cookie — which is exactly why the
// Access-Control-Allow-Origin is always echoed as the specific origin and never "*".
export const CORS_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
export const CORS_ALLOWED_HEADERS = 'Content-Type, X-Request-Id, If-None-Match, If-Match';
export const CORS_EXPOSED_HEADERS =
  'ETag, X-Idempotency-Replayed, X-Request-ID, X-Tenant, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After';
export const CORS_MAX_AGE = '600';

// Parse the comma-separated allowlist; blank entries are dropped.
export const parseAllowedOrigins = (csv?: string): string[] =>
  (csv ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

// CORS response headers for a cross-origin request from an allowed Origin. Returns an empty
// object when no CORS layer is needed (no Origin, or same-origin) or the Origin is not
// allowed — callers treat "empty" as "attach nothing".
export const corsHeadersFor = (
  origin: string | null,
  selfOrigin: string,
  allowedOrigins: readonly string[],
): Record<string, string> => {
  if (!origin || origin === selfOrigin || !allowedOrigins.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Expose-Headers': CORS_EXPOSED_HEADERS,
    Vary: 'Origin',
  };
};
