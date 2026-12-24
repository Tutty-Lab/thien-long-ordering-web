import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { VercelRequest, VercelResponse } from '../api/index.js';
import { choosable, inStock, itemGroups, openCategoryNames } from './catalog.js';
import { orderInput } from './contracts.js';
import { insertOnce, sql } from './db.js';
import { errorBody, typeForStatus } from './errors.js';
import { computeETag, ifNoneMatchSatisfied } from './etag.js';
import { priceOptions, type Option } from './options.js';
import { berlinDate, closedReason, pickupDays } from './ordering.js';
import { berlinDayRangeUtc, berlinParts, pickAutoPromotion, redeemCoupon, type Promotion } from './promotions.js';
import type { RateLimitPolicyName } from './rate-limit-policies.js';
import { readShop } from './shop.js';
import { tenantId } from './tenant.js';

type Context = { limit: (policy: RateLimitPolicyName, scope?: string) => Promise<boolean> };
type Route = (req: VercelRequest, res: VercelResponse, ctx: Context) => Promise<unknown>;

const MINUTE = 60_000;
/** A guest who chose the first free time still gets it when paying took a few minutes. */
const PICKUP_GRACE = 10 * MINUTE;

const orderStatus = z.enum(['NEW', 'PREPARING', 'READY', 'DONE', 'CANCELLED']);

// `reason` is what a page translates; `message` stays for scripts and logs.
export const refuse = (
  res: VercelResponse,
  status: number,
  message: string,
  reason?: string,
  extra?: Record<string, unknown>,
) => res.status(status).json(errorBody(typeForStatus(status), message, reason ? { reason, ...extra } : extra));

/** Private polling response: the page sends back the ETag it holds and gets an empty 304 while nothing changed. */
export function sendPolled(req: VercelRequest, res: VercelResponse, payload: unknown) {
  const etag = computeETag(JSON.stringify(payload));
  res.setHeader('ETag', etag);
  return ifNoneMatchSatisfied(req.headers['if-none-match'], etag)
    ? res.status(304).json(undefined)
    : res.status(200).json(payload);
}

type Line = { id: string; name: string; quantity: number; unitCents: number; note?: string; options: Option[] };

const activePromotions = async (): Promise<Promotion[]> =>
  sql`SELECT id,name,description,type,percent,amount_cents,min_order_cents,order_mode AS "orderMode",customer,once_per_customer AS "oncePerCustomer",exclusive,display,days,from_time AS "fromTime",to_time AS "toTime",coupon,active,used FROM promotions WHERE active=true AND tenant_id=${tenantId()}`;

const forEveryone = (p: Promotion) => p.customer === 'any' && !p.oncePerCustomer;

/** Promotions this guest may use. A table order has no phone number, so it gets the unrestricted ones only. */
async function promotionsFor(phone: string | null, promos: Promotion[]) {
  if (promos.every(forEveryone)) return promos;
  if (!phone) return promos.filter(forEveryone);
  const past: { promotion_id: string | null }[] =
    await sql`SELECT DISTINCT promotion_id FROM orders WHERE phone=${phone} AND status<>'CANCELLED' AND tenant_id=${tenantId()}`;
  const returning = past.length > 0;
  const used = new Set(past.map((r) => r.promotion_id));
  return promos.filter(
    (p) =>
      (p.customer === 'any' || (p.customer === 'new' ? !returning : returning)) && !(p.oncePerCustomer && used.has(p.id)),
  );
}

const placeOrder: Route = async (req, res, { limit }) => {
  const parsed = orderInput.safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Invalid order');
  const input = parsed.data;
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const receipt = (o: Record<string, any>) => ({
    id: o.id,
    number: o.number,
    total: Number(o.total_cents) / 100,
    discount: Number(o.discount_cents) / 100,
    status: o.status,
    dueAt: o.due_at,
  });
  const [previous] =
    await sql`SELECT id,number,total_cents,discount_cents,status,due_at,request_hash FROM orders WHERE idempotency_key=${input.key} AND tenant_id=${tenantId()}`;
  if (previous) {
    if (previous.request_hash !== hash) return refuse(res, 409, 'Idempotency conflict');
    res.setHeader('X-Idempotency-Replayed', 'true');
    return res.json(receipt(previous));
  }
  if (!(await limit(input.mode === 'table' ? 'tableOrder' : 'orderCreate'))) return;

  const now = new Date();
  const shop = await readShop();
  if (input.mode === 'table' && !shop.tableOrders) return refuse(res, 409, 'Table orders are off', 'table-off');
  const requested = 'pickupAt' in input && input.pickupAt ? new Date(input.pickupAt) : null;
  if (requested) {
    const offered = pickupDays(shop, new Date(+now - PICKUP_GRACE)).flatMap((day) => day.times);
    if (!offered.includes(requested.toISOString())) return refuse(res, 409, 'Pickup time unavailable', 'pickup-time');
  } else {
    const closed = closedReason(shop, now);
    if (closed) return refuse(res, 409, 'Not accepting orders', closed);
  }

  const readyAround = requested ?? now;
  const open = await openCategoryNames(readyAround);
  const groups = await itemGroups(readyAround);
  const dishes: Record<string, any>[] =
    await sql`SELECT id,name,category,COALESCE(sale_cents,price_cents) AS price,available,back_at FROM menu_items WHERE hidden=false AND tenant_id=${tenantId()}`;
  const catalog = new Map(dishes.map((dish) => [dish.id, dish]));
  const lines: Line[] = [];
  for (const line of input.items) {
    const dish = catalog.get(line.id);
    const choices = groups.get(line.id) ?? [];
    if (!dish || !open.has(dish.category) || !inStock(dish, readyAround) || !choosable(choices))
      return refuse(res, 400, 'Item unavailable', 'item-unavailable', { item: line.id });
    const priced = priceOptions(choices, line.options);
    if ('error' in priced) return refuse(res, 400, priced.error, 'options', { item: line.id });
    lines.push({
      id: line.id,
      name: dish.name,
      quantity: line.quantity,
      unitCents: Number(dish.price) + priced.surchargeCents,
      options: priced.snapshot,
      ...(line.note ? { note: line.note } : {}),
    });
  }

  const subtotal = lines.reduce((sum, x) => sum + x.unitCents * x.quantity, 0);
  const cart = { ...berlinParts(now), subtotalCents: subtotal, orderMode: input.mode ?? ('pickup' as const) };
  const promos = await promotionsFor(input.mode === 'table' ? null : input.phone, await activePromotions());
  let best = pickAutoPromotion(promos, cart);
  if (input.coupon) {
    const coupon = redeemCoupon(promos, input.coupon, cart);
    if ('error' in coupon)
      return refuse(res, 400, 'Coupon not valid', 'coupon-' + coupon.error, {
        minOrderCents: coupon.error === 'minimum' ? coupon.minOrderCents : undefined,
      });
    if (!best || coupon.discountCents >= best.discountCents) best = coupon; // one discount per order: the better one
  }

  const id = randomUUID();
  const discount = best?.discountCents ?? 0;
  const [{ last }] =
    await sql`SELECT MAX(number) AS last FROM orders WHERE tenant_id=${tenantId()} AND created_at>=${berlinDayRangeUtc(berlinDate(now)).start}`;
  const due = shop.autoAccept ? (requested ?? new Date(+now + shop.preparationMinutes * MINUTE)) : null;
  await insertOnce`INSERT INTO orders(id,number,idempotency_key,request_hash,customer_name,phone,address,table_number,note,items,total_cents,discount_cents,promotion_id,status,created_at,requested_at,accepted_at,due_at,tenant_id) VALUES(${id},${Number(last ?? 0) + 1},${input.key},${hash},${input.name},${input.phone},${input.address},${input.tableNumber ?? null},${input.note},${JSON.stringify(lines)},${subtotal - discount},${discount},${best?.promo.id ?? null},${shop.autoAccept ? 'PREPARING' : 'NEW'},${now},${requested},${shop.autoAccept ? now : null},${due},${tenantId()})`;
  const [row] =
    await sql`SELECT id,number,total_cents,discount_cents,status,due_at,request_hash FROM orders WHERE idempotency_key=${input.key} AND tenant_id=${tenantId()}`;
  if (row.request_hash !== hash) return refuse(res, 409, 'Idempotency conflict');
  if (row.id !== id) res.setHeader('X-Idempotency-Replayed', 'true');
  else if (best) await sql`UPDATE promotions SET used=used+1 WHERE id=${best.promo.id} AND tenant_id=${tenantId()}`;
  return res.status(201).json(receipt(row));
};

// Public order lookup by UUID (the id acts as an unguessable access token). No PII is returned.
const lookupOrder: Route = async (req, res, { limit }) => {
  const parsed = z.uuid().safeParse(req.query.id);
  if (!parsed.success) return refuse(res, 400, 'Invalid order ID');
  if (!(await limit('orderLookup'))) return;
  const [o] =
    await sql`SELECT id,number,items,total_cents,discount_cents,status,table_number,created_at,requested_at,due_at,cancel_reason FROM orders WHERE id=${parsed.data} AND tenant_id=${tenantId()}`;
  if (!o) return refuse(res, 404, 'Order not found');
  return res.json({
    id: o.id,
    number: o.number,
    status: o.status,
    totalCents: Number(o.total_cents),
    discountCents: Number(o.discount_cents),
    tableNumber: o.table_number,
    createdAt: o.created_at,
    requestedAt: o.requested_at,
    dueAt: o.due_at,
    cancelReason: o.cancel_reason,
    items: (o.items as Line[]).map((x) => ({
      name: x.name,
      quantity: Number(x.quantity),
      options: (x.options ?? []).map((option) => option.name),
    })),
  });
};

const pickupTimes: Route = async (_req, res) => {
  const shop = await readShop();
  return res.json({ days: pickupDays(shop) });
};

const couponInput = z.object({
  code: z.string().trim().min(1).max(40),
  subtotalCents: z.number().int().min(1).max(10_000_000),
  mode: z.enum(['pickup', 'table']).default('pickup'),
});
/** A preview for the basket. The order itself checks the code again, then with the guest's phone number. */
const checkCoupon: Route = async (req, res, { limit }) => {
  if (!(await limit('couponCheck'))) return;
  const parsed = couponInput.safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Coupon not valid', 'coupon-invalid');
  const { code, subtotalCents, mode } = parsed.data;
  const result = redeemCoupon(await activePromotions(), code, { ...berlinParts(), subtotalCents, orderMode: mode });
  if ('error' in result)
    return refuse(res, 400, 'Coupon not valid', 'coupon-' + result.error, {
      minOrderCents: result.error === 'minimum' ? result.minOrderCents : undefined,
    });
  return res.json({ name: result.promo.name, discountCents: result.discountCents });
};

// Every open order, however old (a pickup may be planned days ahead), plus the latest 200.
const listOrders: Route = async (req, res) =>
  sendPolled(
    req,
    res,
    await sql`SELECT id,number,customer_name,phone,address,table_number AS "tableNumber",note,items,total_cents,discount_cents,status,created_at,requested_at,accepted_at,due_at,cancel_reason FROM orders WHERE tenant_id=${tenantId()} AND (status IN ('NEW','PREPARING','READY') OR id IN (SELECT id FROM orders WHERE tenant_id=${tenantId()} ORDER BY created_at DESC LIMIT 200)) ORDER BY created_at DESC`,
  );

const orderPatch = z
  .object({
    id: z.uuid(),
    status: orderStatus.optional(),
    /** The status the page was showing. Refused when another device has moved the order on meanwhile. */
    from: orderStatus.optional(),
    /** Ready in this many minutes from now. */
    minutes: z.number().int().min(1).max(600).optional(),
    /** Shown to the guest when the order is refused or cancelled. */
    reason: z.string().trim().max(300).optional(),
  })
  .refine((x) => x.status || x.minutes);

export async function moveOrder(change: z.infer<typeof orderPatch>, now = new Date()) {
  const [order] =
    await sql`SELECT status,requested_at,accepted_at,due_at,cancel_reason FROM orders WHERE id=${change.id} AND tenant_id=${tenantId()}`;
  if (!order) return 'missing' as const;
  if (change.from && change.from !== order.status) return 'stale' as const;
  const status = change.status ?? order.status;
  const waiting = status === 'NEW';
  const { preparationMinutes } = await readShop();
  const accepted = waiting ? null : (order.accepted_at ?? (status === 'CANCELLED' ? null : now));
  const due = waiting
    ? null
    : change.minutes
      ? new Date(+now + change.minutes * MINUTE)
      : (order.due_at ??
        (status === 'CANCELLED' ? null : (order.requested_at ?? new Date(+now + preparationMinutes * MINUTE))));
  const reason = status === 'CANCELLED' ? (change.reason ?? order.cancel_reason) : '';
  await sql`UPDATE orders SET status=${status},accepted_at=${accepted},due_at=${due},cancel_reason=${reason} WHERE id=${change.id} AND tenant_id=${tenantId()}`;
  return 'ok' as const;
}

const patchOrder: Route = async (req, res) => {
  const parsed = orderPatch.safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Invalid status or order ID');
  const result = await moveOrder(parsed.data);
  if (result === 'missing') return res.status(404).json({ ok: false });
  if (result === 'stale') return refuse(res, 409, 'Order already changed', 'stale');
  return res.json({ ok: true });
};

const routes: Record<string, Partial<Record<string, Route>>> = {
  orders: { POST: placeOrder },
  order: { GET: lookupOrder },
  'pickup-times': { GET: pickupTimes },
  coupon: { POST: checkCoupon },
  'admin-orders': { GET: listOrders, PATCH: patchOrder },
};

/** Ordering endpoints, public and admin. The caller has already authenticated `admin-*` actions. */
export async function ordering(req: VercelRequest, res: VercelResponse, ctx: Context): Promise<boolean> {
  const action = String(req.query.action || '');
  const route = Object.hasOwn(routes, action) ? routes[action][req.method ?? ''] : undefined;
  if (!route) return false;
  await route(req, res, ctx);
  return true;
}
