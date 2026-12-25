import { AsyncLocalStorage } from 'node:async_hooks';

// Every shop-scoped row was backfilled to this tenant in Phase 0 (migration v8). It is the
// single-tenant fallback so existing hosts keep working until each tenant has a domain mapped
// in the `tenants` table.
export const DEFAULT_TENANT_ID = 't0000000-0000-4000-8000-000000000001';
export const DEFAULT_TENANT_SLUG = 'thien-long';

export interface Tenant { id: string; slug: string; }

const store = new AsyncLocalStorage<Tenant>();

// Run `work` with `tenant` as the active tenant for every query it makes. Uses run() (not
// enterWith(), which the Workers runtime does not support) so it works on both runtimes.
export function runWithTenant<T>(tenant: Tenant, work: () => T): T {
  return store.run(tenant, work);
}

// The active tenant. Throwing here means a query ran outside runWithTenant — a scoping bug, not a
// user error — so it surfaces as a 5xx rather than silently reading another tenant's rows.
export function currentTenant(): Tenant {
  const tenant = store.getStore();
  if (!tenant) throw new Error('No tenant in context');
  return tenant;
}

// Convenience for query scoping: `WHERE tenant_id=${tenantId()}`.
export function tenantId(): string {
  return currentTenant().id;
}

// A Host header reduced to a bare host for tenant matching: drop the port, l-case, and strip a
// leading admin./shop./www. label so all of a tenant's subdomains map to one registrable domain.
export function normalizeHost(host: string | string[] | undefined): string {
  const raw = Array.isArray(host) ? host[0] : host;
  const bare = (raw ?? '').toLowerCase().split(':')[0].trim();
  return bare.replace(/\.$/, '').replace(/^(?:admin|shop|www)\./, '');
}

// Hosts that show the flagship without naming a shop: its own domains, deployments, a developer's machine.
// src/lib/tenant.ts in the frontend holds the same list.
const SHARED_HOSTS = /(^|\.)(thien-long\.de|thienlongparadies\.de|pages\.dev|workers\.dev|localhost)$|^[\d.]+$|^\[/;
export const isSharedHost = (host: string) => SHARED_HOSTS.test(host);

// An explicit tenant override (x-tenant header or ?tenant=), '' when there is none. A value that cannot
// name a shop becomes '-', which no shop has: a typo is an unknown shop and never the flagship.
export function sanitizeTenantRef(raw: string | string[] | undefined): string {
  const value = (Array.isArray(raw) ? raw[0] : raw) ?? '';
  return !value || /^[a-zA-Z0-9._-]{1,64}$/.test(value) ? value : '-';
}
