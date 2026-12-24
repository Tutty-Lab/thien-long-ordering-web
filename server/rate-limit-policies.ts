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
  // Guests keep their order page open, also several on one Wi-Fi; order ids cannot be guessed.
  orderLookup: { limit: 600, windowSeconds: 300, message: 'Too many requests' },
  couponCheck: { limit: 20, windowSeconds: 600, message: 'Too many attempts' },
} as const;

export type RateLimitPolicyName = keyof typeof RATE_LIMIT_POLICIES;
