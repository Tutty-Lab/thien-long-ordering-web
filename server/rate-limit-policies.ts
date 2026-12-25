// Rate-limit policies, adapted from the timmo-hrm-backend standard to this Cloudflare Worker.
// `limit` is the max hits allowed within `windowSeconds` (a fixed window per key; see recordHit()).
// Auth-sensitive tiers use a longer window so a slow brute-force cannot reset every few minutes.
// Keep the names operation-oriented so new routes pick an existing tier instead of inventing a bucket.
// Every bucket is per tenant and may carry a scope (usually the action), so two operations that share a
// tier do not eat each other's quota.
export const RATE_LIMIT_POLICIES = {
  login: { limit: 10, windowSeconds: 900, message: 'Too many attempts' },
  changePassword: { limit: 5, windowSeconds: 900, message: 'Too many attempts' },
  provision: { limit: 10, windowSeconds: 3600, message: 'Too many requests' },
  tenantAdmin: { limit: 60, windowSeconds: 3600, message: 'Too many requests' },
  adminWrite: { limit: 180, windowSeconds: 300, message: 'Too many changes' },
  adminReport: { limit: 30, windowSeconds: 300, message: 'Too many reports' },
  publicForm: { limit: 10, windowSeconds: 600, message: 'Too many requests' },
  orderCreate: { limit: 10, windowSeconds: 300, message: 'Too many orders' },
  // Every table in the dining room reaches us through the shop's one Wi-Fi address.
  tableOrder: { limit: 40, windowSeconds: 300, message: 'Too many orders' },
  // An open order page asks 20 times in this window, and a full dining room shares one Wi-Fi. Ids cannot be guessed.
  orderLookup: { limit: 3000, windowSeconds: 300, message: 'Too many requests' },
  // Three of these per guest who orders, and again a whole dining room behind one address.
  visit: { limit: 300, windowSeconds: 300, message: 'Too many requests' },
  couponCheck: { limit: 20, windowSeconds: 600, message: 'Too many attempts' },
} as const;

export type RateLimitPolicyName = keyof typeof RATE_LIMIT_POLICIES;

/** Who a limit counts. An IPv6 line has a whole /64 to itself, so a new address from it is still the same visitor. */
export function visitorOf(ip: string): string {
  if (!ip.includes(':')) return ip;
  const mapped = /^::ffff:([\d.]+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = tail === undefined ? [] : Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0');
  return [...left, ...gap, ...right].slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':');
}
