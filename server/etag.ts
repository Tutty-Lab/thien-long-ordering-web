import { createHash } from 'node:crypto';

// Conditional-GET support (RFC 7232), adapted from the timmo-hrm-backend standard.
// A weak ETag over the serialized response body lets clients and CDNs revalidate with
// If-None-Match and get a 304 instead of re-downloading an unchanged payload.

// Weak tag: the body is JSON that may be re-serialized to equivalent-but-different bytes,
// so byte equality is not promised — weak comparison is the correct match for GET.
export const computeETag = (body: string): string =>
  'W/"' + createHash('sha256').update(body).digest('hex').slice(0, 32) + '"';

// RFC 7232 §3.2: If-None-Match may carry a comma-separated list or "*", and GET/HEAD must
// use the weak comparison function — so strip any "W/" prefix on both sides before matching.
export const ifNoneMatchSatisfied = (
  header: string | string[] | undefined,
  etag: string,
): boolean => {
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (!raw) return false;
  const normalize = (tag: string) => tag.trim().replace(/^W\//, '');
  const target = normalize(etag);
  return raw.split(',').some((tag) => {
    const value = tag.trim();
    return value === '*' || normalize(value) === target;
  });
};
