// Structured request logging, adapted from the timmo-hrm-backend standard.
//
// Dependency-free so it runs unchanged on Node (dev server) and on the Cloudflare
// Worker, where structured console output is picked up by `wrangler tail` / CF logs.
// Design choice: request bodies are NEVER logged, so no PII or secrets can leak — this
// replaces HRM's pino redaction with a simpler "log metadata only" rule.
import { randomUUID } from 'node:crypto';

const MAX_REQUEST_ID = 128;
const MAX_ERROR_MESSAGE = 300;
const SERVICE = 'thienlong-api';

// Honor a caller-supplied X-Request-Id (trimmed, length-capped) so one id spans
// client → API → logs; otherwise mint a fresh one.
export const resolveRequestId = (incoming?: string | string[]): string => {
  const raw = Array.isArray(incoming) ? incoming[0] : incoming;
  // Strip anything outside a safe id charset so a client value can never inject a
  // header (CRLF) or corrupt a log line; fall back to a fresh id if nothing is left.
  const sanitized = (raw ?? '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, MAX_REQUEST_ID);
  return sanitized.length > 0 ? sanitized : randomUUID();
};

type RequestLog = {
  requestId: string;
  method: string;
  action: string;
  status: number;
  durationMs: number;
  ip?: string;
};

type ErrorLog = {
  requestId: string;
  action: string;
  status: number;
  errorName: string;
  message?: string;
};

// One structured line per handled API request (metadata only, never the body).
export const logRequest = (entry: RequestLog): void => {
  console.log(
    JSON.stringify({ level: 'info', event: 'request', service: SERVICE, time: new Date().toISOString(), ...entry }),
  );
};

// Structured error line. A short message is kept only for server-side failures (5xx),
// where it is the runtime's own text and is needed to diagnose a 500 — never request data.
export const logRequestError = (entry: ErrorLog): void => {
  const record: Record<string, unknown> = {
    level: 'error',
    event: 'request_failed',
    service: SERVICE,
    time: new Date().toISOString(),
    requestId: entry.requestId,
    action: entry.action,
    status: entry.status,
    errorName: entry.errorName,
  };
  if (entry.status >= 500 && entry.message) record['message'] = entry.message.slice(0, MAX_ERROR_MESSAGE);
  console.error(JSON.stringify(record));
};

// A notice that a phone's push service did not take. The phone's address works like a password: only its host is logged.
export const logPushFailure = (entry: { host: string; status?: number; message: string }): void => {
  console.error(
    JSON.stringify({
      level: 'error',
      event: 'push_failed',
      service: SERVICE,
      time: new Date().toISOString(),
      ...entry,
      message: entry.message.slice(0, MAX_ERROR_MESSAGE),
    }),
  );
};
