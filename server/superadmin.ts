import { createHmac } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '../api/index.js';
import { adminCookieName, readCredential, signingKey } from './admin-password.js';
import { errorBody, typeForStatus } from './errors.js';
import type { RateLimitPolicyName } from './rate-limit-policies.js';
import { push } from './push.js';
import { equal, session, sessionCookie, valid } from './security.js';
import { runWithTenant, sanitizeTenantRef } from './tenant.js';
import {
  deprovisionTenant,
  findTenantRow,
  listTenants,
  provisionInput,
  provisionTenant,
  resetTenantAdmin,
  seedMenu,
  seedMenuInput,
  tenantPatch,
  updateTenant,
} from './tenants.js';
import { isSignedOut, signOut } from './signed-out.js';
import { waitingShops } from './waiting.js';

const SUPER_COOKIE = 'tl_super';

type Context = {
  provisionSecret: string;
  sessionSecret: string;
  bootstrap: string;
  /** Requests to the whole platform since it last started. */
  metrics?: () => Record<string, number>;
  limit: (policy: RateLimitPolicyName, scope?: string) => Promise<boolean>;
};
type Route = (req: VercelRequest, res: VercelResponse, ctx: Context) => Promise<unknown>;

const configured = (ctx: Context) => ctx.provisionSecret.length >= 32 && ctx.sessionSecret.length >= 32;

// Bound to PROVISION_SECRET, so rotating that secret signs every operator out.
const superKey = (ctx: Context) =>
  createHmac('sha256', ctx.sessionSecret)
    .update('superadmin-session:' + ctx.provisionSecret)
    .digest('hex');

// The operator is either the /superadmin page (signed cookie) or a script (Bearer PROVISION_SECRET).
// A shop's own admin session never passes: a shop owner must not create or manage other shops.
async function isSuperadmin(req: VercelRequest, ctx: Context) {
  if (!configured(ctx)) return false;
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (bearer && equal(bearer, ctx.provisionSecret)) return true;
  const token = req.cookies?.[SUPER_COOKIE];
  return !!token && valid(token, superKey(ctx)) && !(await isSignedOut(token));
}

// `reason` is the machine-readable part the /superadmin page translates; `message` stays for scripts.
const refuse = (res: VercelResponse, status: number, message: string, reason?: string) =>
  res.status(status).json(errorBody(typeForStatus(status), message, reason ? { reason } : undefined));

// Management accepts a slug or a tenant id, and reaches disabled shops too.
async function target(req: VercelRequest, res: VercelResponse) {
  const ref = sanitizeTenantRef(String(req.body?.id ?? ''));
  if (!ref) {
    refuse(res, 400, 'Missing id');
    return null;
  }
  const tenant = await findTenantRow(ref);
  if (!tenant) refuse(res, 404, 'Tenant not found', 'not-found');
  return tenant;
}

const open: Record<string, Partial<Record<string, Route>>> = {
  'super-session': {
    GET: async (req, res, ctx) =>
      res.json({ authenticated: await isSuperadmin(req, ctx), configured: configured(ctx) }),
  },
  'super-login': {
    POST: async (req, res, ctx) => {
      if (!(await ctx.limit('login', 'super'))) return true;
      if (!configured(ctx)) return refuse(res, 503, 'Superadmin not configured', 'not-configured');
      if (!equal(String(req.body?.secret ?? ''), ctx.provisionSecret)) return refuse(res, 401, 'Invalid credentials');
      res.setHeader('Set-Cookie', sessionCookie(SUPER_COOKIE, session(superKey(ctx))));
      return res.json({ authenticated: true });
    },
  },
  'super-logout': {
    POST: async (req, res, ctx) => {
      const token = req.cookies?.[SUPER_COOKIE];
      if (token && configured(ctx) && valid(token, superKey(ctx))) await signOut(token);
      res.setHeader('Set-Cookie', sessionCookie(SUPER_COOKIE, ''));
      return res.json({ ok: true });
    },
  },
};

const operatorPush: Route = (req, res) => push(req, res, null);

const guarded: Record<string, Partial<Record<string, Route>>> = {
  tenants: { GET: async (_req, res) => res.json(await listTenants()) },
  'super-metrics': { GET: async (_req, res, ctx) => res.json(ctx.metrics?.() ?? {}) },
  'super-waiting': { GET: async (_req, res) => res.json(await waitingShops()) },
  'super-push': { GET: operatorPush, POST: operatorPush, DELETE: operatorPush },
  'provision-tenant': {
    POST: async (req, res, ctx) => {
      if (!(await ctx.limit('provision', 'create'))) return true;
      const parsed = provisionInput.safeParse(req.body);
      if (!parsed.success)
        return res
          .status(400)
          .json(errorBody('/request/invalid', 'Invalid tenant', { field: parsed.error.issues[0]?.path.join('.') }));
      const created = await provisionTenant(parsed.data, ctx.bootstrap);
      if (!created.ok)
        return refuse(
          res,
          409,
          created.reason === 'slug-taken' ? 'Slug already exists' : 'Domain already in use',
          created.reason,
        );
      return res.status(201).json({ id: created.id, slug: created.slug, adminPassword: created.adminPassword });
    },
  },
  // Copy a source shop's catalog into an empty target so a new shop isn't blank.
  'seed-menu': {
    POST: async (req, res, ctx) => {
      if (!(await ctx.limit('provision', 'seed'))) return true;
      const parsed = seedMenuInput.safeParse(req.body);
      if (!parsed.success) return refuse(res, 400, 'Invalid request');
      const result = await seedMenu(parsed.data);
      if (!result.ok)
        return result.reason === 'target-not-empty'
          ? refuse(res, 409, 'Target already has a menu', result.reason)
          : refuse(res, 404, 'Tenant not found', result.reason);
      return res.json({ items: result.items });
    },
  },
  'update-tenant': {
    POST: async (req, res, ctx) => {
      if (!(await ctx.limit('tenantAdmin', 'update'))) return true;
      const tenant = await target(req, res);
      if (!tenant) return true;
      const parsed = tenantPatch.safeParse(req.body);
      if (!parsed.success)
        return res
          .status(400)
          .json(errorBody('/request/invalid', 'Invalid update', { field: parsed.error.issues[0]?.path.join('.') }));
      const result = await updateTenant(tenant.id, parsed.data);
      if (result === 'not-found') return refuse(res, 404, 'Tenant not found', result);
      if (result === 'disable-default') return refuse(res, 409, 'Cannot disable the default tenant', result);
      if (result === 'domain-taken') return refuse(res, 409, 'Domain already in use', result);
      return res.json({ ok: true });
    },
  },
  // Permanent wipe of a shop and all its rows: slug confirmation required, never the flagship.
  'deprovision-tenant': {
    POST: async (req, res, ctx) => {
      if (!(await ctx.limit('tenantAdmin', 'deprovision'))) return true;
      const tenant = await target(req, res);
      if (!tenant) return true;
      const result = await deprovisionTenant(tenant.id, String(req.body?.confirm ?? ''));
      if (result === 'not-found') return refuse(res, 404, 'Tenant not found', result);
      if (result === 'is-default') return refuse(res, 409, 'Cannot deprovision the default tenant', result);
      if (result === 'bad-confirm') return refuse(res, 400, 'confirm must equal the tenant slug', result);
      return res.json({ ok: true, deprovisioned: tenant.id });
    },
  },
  // Issue a fresh admin password for a shop (lost password, or a shop created before per-shop
  // credentials). Returned once and stored only as a hash; it also signs that shop's admins out.
  'reset-tenant-admin': {
    POST: async (req, res, ctx) => {
      if (!(await ctx.limit('tenantAdmin', 'reset'))) return true;
      const tenant = await target(req, res);
      if (!tenant) return true;
      return res.json({ slug: tenant.slug, adminPassword: await resetTenantAdmin(tenant.id, ctx.bootstrap) });
    },
  },
  // Open a shop's admin as the operator, without knowing or changing the owner's password.
  'enter-tenant': {
    POST: async (req, res, ctx) => {
      if (!(await ctx.limit('tenantAdmin', 'enter'))) return true;
      const tenant = await target(req, res);
      if (!tenant) return true;
      if (!tenant.active) return refuse(res, 409, 'Tenant is disabled', 'disabled');
      const token = await runWithTenant(tenant, async () =>
        session(signingKey(ctx.sessionSecret, await readCredential())),
      );
      res.setHeader('Set-Cookie', sessionCookie(adminCookieName(tenant), token));
      return res.json({ slug: tenant.slug });
    },
  },
};

// Cross-tenant operator endpoints. Returns false when `action` is not one of them.
export async function superadmin(req: VercelRequest, res: VercelResponse, ctx: Context): Promise<boolean> {
  const action = String(req.query.action || '');
  const routes = Object.hasOwn(open, action) ? open : Object.hasOwn(guarded, action) ? guarded : null;
  if (!routes) return false;
  if (routes === guarded && !(await isSuperadmin(req, ctx))) {
    refuse(res, 401, 'Authentication required');
    return true;
  }
  const route = routes[action][req.method ?? ''];
  if (route) await route(req, res, ctx);
  else refuse(res, 405, 'Method not allowed');
  return true;
}
