import { createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { VercelRequest, VercelResponse } from '../api/index.js';
import { sql } from './db.js';
import { refuse } from './errors.js';
import type { Option } from './options.js';
import { moveOrder, sendPolled } from './orders.js';
import type { RateLimitPolicyName } from './rate-limit-policies.js';
import { equal, sessionCookie } from './security.js';
import { readShop } from './shop.js';
import { DEFAULT_TENANT_ID, currentTenant, tenantId } from './tenant.js';

// The kitchen's own view of the orders: dishes, choices, notes and times. It never carries prices, phone
// numbers or settings, so a phone in the kitchen does not need the owner's password.
//
// Access is a link the owner hands over. Its key is derived from SESSION_SECRET and a random value stored
// with the shop: nothing usable sits in the database, and a new value locks every kitchen phone out at once.

type Context = {
  secret: string;
  /** The caller holds this shop's admin session; the owner may look into the kitchen too. */
  admin: boolean;
  limit: (policy: RateLimitPolicyName, scope?: string) => Promise<boolean>;
};
type Route = (req: VercelRequest, res: VercelResponse, ctx: Context) => Promise<unknown>;

const KITCHEN_SECONDS = 60 * 24 * 3600; // a phone in the kitchen stays signed in for two months
const RECENT = 12 * 3_600_000;

const cookieName = () => {
  const tenant = currentTenant();
  return tenant.id === DEFAULT_TENANT_ID ? 'tl_kitchen' : 'tl_kitchen_' + tenant.slug;
};

async function currentKey(secret: string): Promise<string | null> {
  const [row] = await sql`SELECT kitchen_key FROM restaurant_settings WHERE tenant_id=${tenantId()}`;
  if (!row?.kitchen_key || secret.length < 32) return null;
  return createHmac('sha256', secret).update(`kitchen:${tenantId()}:${row.kitchen_key}`).digest('base64url');
}
async function holdsKey(value: unknown, secret: string) {
  const key = await currentKey(secret);
  return !!key && typeof value === 'string' && equal(value, key);
}

type Line = { name: string; quantity: number; note?: string; options?: Option[] };

const tickets: Route = async (req, res) => {
  const since = new Date(Date.now() - RECENT);
  const rows: Record<string, any>[] =
    await sql`SELECT id,number,status,table_number,(SELECT party_size FROM reservations WHERE id=reservation_id) AS guests,delivery_fee_cents IS NOT NULL AS delivery,customer_name,note,items,created_at,requested_at,due_at FROM orders WHERE tenant_id=${tenantId()} AND (status='PREPARING' OR status='READY' AND left_at IS NULL AND due_at>=${since}) ORDER BY due_at,created_at`;
  return sendPolled(
    req,
    res,
    rows.map((o) => ({
      id: o.id,
      number: o.number,
      status: o.status,
      tableNumber: o.table_number,
      guests: o.guests,
      delivery: o.delivery,
      customer: o.customer_name,
      note: o.note,
      createdAt: o.created_at,
      requestedAt: o.requested_at,
      dueAt: o.due_at,
      items: (o.items as Line[]).map((x) => ({
        name: x.name,
        quantity: Number(x.quantity),
        options: (x.options ?? []).map((option) => option.name),
        note: x.note ?? '',
      })),
    })),
  );
};

// The kitchen only reports "ready", or takes that back. Accepting and refusing stays with the owner.
const ticketPatch = z.object({ id: z.uuid(), status: z.enum(['PREPARING', 'READY']) }).strict();
const finish: Route = async (req, res, { limit }) => {
  if (!(await limit('adminWrite', 'kitchen'))) return;
  const parsed = ticketPatch.safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Invalid ticket');
  const { id, status } = parsed.data;
  const result = await moveOrder({ id, status, from: status === 'READY' ? 'PREPARING' : 'READY' });
  if (result === 'missing') return res.status(404).json({ ok: false });
  if (result === 'stale') return refuse(res, 409, 'Order already changed', 'stale');
  return res.json({ ok: true });
};

const open: Record<string, Partial<Record<string, Route>>> = {
  'kitchen-login': {
    POST: async (req, res, { secret, limit }) => {
      if (!(await limit('login', 'kitchen'))) return;
      if (!(await holdsKey(req.body?.key, secret))) return refuse(res, 401, 'Invalid kitchen link');
      res.setHeader('Set-Cookie', sessionCookie(cookieName(), String(req.body.key), KITCHEN_SECONDS));
      return res.json({ authenticated: true });
    },
  },
  'kitchen-logout': {
    POST: async (_req, res) => {
      res.setHeader('Set-Cookie', sessionCookie(cookieName(), ''));
      return res.json({ ok: true });
    },
  },
  'kitchen-session': {
    GET: async (req, res, ctx) => {
      const authenticated = ctx.admin || (await holdsKey(req.cookies?.[cookieName()], ctx.secret));
      return res.json({ authenticated, name: (await readShop()).name });
    },
  },
};
const staff: Record<string, Partial<Record<string, Route>>> = {
  'kitchen-orders': { GET: tickets, PATCH: finish },
};
// Reached only with an admin session: the caller refuses every other `admin-*` request.
const owner: Record<string, Partial<Record<string, Route>>> = {
  'admin-kitchen': {
    GET: async (_req, res, { secret }) => res.json({ key: await currentKey(secret) }),
    POST: async (_req, res, { secret }) => {
      await sql`UPDATE restaurant_settings SET kitchen_key=${randomBytes(16).toString('hex')} WHERE tenant_id=${tenantId()}`;
      return res.json({ key: await currentKey(secret) });
    },
    DELETE: async (_req, res) => {
      await sql`UPDATE restaurant_settings SET kitchen_key=${null} WHERE tenant_id=${tenantId()}`;
      return res.json({ key: null });
    },
  },
};

export async function kitchen(req: VercelRequest, res: VercelResponse, ctx: Context): Promise<boolean> {
  const action = String(req.query.action || '');
  const routes = [open, staff, owner].find((group) => Object.hasOwn(group, action));
  if (!routes) return false;
  if (routes === staff && !ctx.admin && !(await holdsKey(req.cookies?.[cookieName()], ctx.secret))) {
    refuse(res, 401, 'Authentication required');
    return true;
  }
  const route = routes[action][req.method ?? ''];
  if (route) await route(req, res, ctx);
  else refuse(res, 405, 'Method not allowed');
  return true;
}
