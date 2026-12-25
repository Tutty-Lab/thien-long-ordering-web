import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { VercelRequest, VercelResponse } from '../api/index.js';
import { choosable, inStock, itemGroups, openCategoryNames } from './catalog.js';
import { couponInput, orderInput, phoneKey } from './contracts.js';
import { insertOnce, sql } from './db.js';
import { addressLines, areaOf, feeFor } from './delivery.js';
import { refuse } from './errors.js';
import { computeETag, ifNoneMatchSatisfied } from './etag.js';
import { priceOptions, type Option } from './options.js';
import { berlinDate, closedReason, pickupDays, pickupOffered } from './ordering.js';
import { berlinDayRangeUtc, berlinParts, pickAutoPromotion, redeemCoupon, subtotalOf, type BasketLine, type Offer, type Promotion } from './promotions.js';
import type { RateLimitPolicyName } from './rate-limit-policies.js';
import { readShop } from './shop.js';
import { activePromotions, countPromotion } from './shop-promotions.js';
import { tenantId } from './tenant.js';
import { countStep } from './visits.js';

type Context = { limit: (policy: RateLimitPolicyName, scope?: string) => Promise<boolean> };
type Route = (req: VercelRequest, res: VercelResponse, ctx: Context) => Promise<unknown>;

const MINUTE = 60_000;

const orderStatus = z.enum(['NEW', 'PREPARING', 'READY', 'DONE', 'CANCELLED']);

/** Private polling response: the page sends back the ETag it holds and gets an empty 304 while nothing changed. */
export function sendPolled(req: VercelRequest, res: VercelResponse, payload: unknown) {
  const etag = computeETag(JSON.stringify(payload));
  res.setHeader('ETag', etag);
  return ifNoneMatchSatisfied(req.headers['if-none-match'], etag)
    ? res.status(304).json(undefined)
    : res.status(200).json(payload);
}

type Line = { id: string; name: string; quantity: number; unitCents: number; note?: string; options: Option[] };

/** What the shop charges for each line, for food that is ready around `at`. Null once it has answered that a line cannot be ordered. */
async function priceItems(res: VercelResponse, items: z.infer<typeof orderInput>['items'], at: Date) {
  const open = await openCategoryNames(at);
  const groups = await itemGroups(at);
  const dishes: Record<string, any>[] =
    await sql`SELECT id,name,category,COALESCE(sale_cents,price_cents) AS price,available,back_at FROM menu_items WHERE hidden=false AND tenant_id=${tenantId()}`;
  const catalog = new Map(dishes.map((dish) => [dish.id, dish]));
  const lines: Line[] = [];
  const basket: BasketLine[] = [];
  for (const { id, quantity, options, note } of items) {
    const dish = catalog.get(id);
    const choices = groups.get(id) ?? [];
    if (!dish || !open.has(dish.category) || !inStock(dish, at) || !choosable(choices)) {
      refuse(res, 400, 'Item unavailable', 'item-unavailable', { item: id });
      return null;
    }
    const priced = priceOptions(choices, options);
    if ('error' in priced) {
      refuse(res, 400, priced.error, 'options', { item: id });
      return null;
    }
    const unitCents = Number(dish.price) + priced.surchargeCents;
    lines.push({ id, name: dish.name, quantity, unitCents, options: priced.snapshot, ...(note ? { note } : {}) });
    basket.push({ id, category: dish.category, quantity, unitCents, dishCents: unitCents - priced.extraCents });
  }
  return { lines, basket };
}

const forEveryone = (p: Promotion) => p.customer === 'any' && !p.oncePerCustomer;

/** Promotions this guest may use. A table order has no phone number, so it gets the unrestricted ones only. */
async function promotionsFor(phone: string | null, promos: Promotion[]) {
  if (promos.every(forEveryone)) return promos;
  if (!phone) return promos.filter(forEveryone);
  const guest = phoneKey(phone);
  const orders: { phone: string; promotion_id: string | null }[] =
    await sql`SELECT DISTINCT phone,promotion_id FROM orders WHERE phone<>'' AND status<>'CANCELLED' AND tenant_id=${tenantId()}`;
  const past = orders.filter((r) => phoneKey(r.phone) === guest);
  const returning = past.length > 0;
  const used = new Set(past.map((r) => r.promotion_id));
  return promos.filter(
    (p) =>
      (p.customer === 'any' || (p.customer === 'new' ? !returning : returning)) && !(p.oncePerCustomer && used.has(p.id)),
  );
}

/** A booked table whose guests may still choose dishes. Its id is as good as a password: only the guest and the shop know it. */
async function tableToCookFor(id: string, now: Date) {
  const [table] =
    await sql`SELECT r.id,r.name,r.phone,r.status,r.reserved_at FROM reservations r JOIN reservation_settings s ON s.tenant_id=r.tenant_id WHERE r.id=${id} AND r.tenant_id=${tenantId()} AND s.preorder=true AND r.status IN ('pending','confirmed') AND r.reserved_at>${now}`;
  return table as { id: string; name: string; phone: string; status: string; reserved_at: Date } | undefined;
}

/** For a guest at home the kitchen's time and the driver's go together. */
const withDriver = <T extends { preparationMinutes: number }>(shop: T, minutes: number): T => ({ ...shop, preparationMinutes: shop.preparationMinutes + minutes });
/** When the kitchen has to be done: so long before a wanted time as the driver needs. */
const readyBy = (requested: Date | null, onTheWay: number, preparationMinutes: number, now: Date) =>
  requested ? new Date(+requested - onTheWay * MINUTE) : new Date(+now + preparationMinutes * MINUTE);

const placeOrder: Route = async (req, res, { limit }) => {
  const parsed = orderInput.safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Invalid order');
  const input = parsed.data;
  // What the page showed is not part of the order: sent again, it is the same one whatever has changed since.
  const { expectedCents, ...content } = input;
  const hash = createHash('sha256').update(JSON.stringify(content)).digest('hex');
  const receipt = (o: Record<string, any>) => ({
    id: o.id,
    number: o.number,
    total: Number(o.total_cents) / 100,
    discount: Number(o.discount_cents) / 100,
    promotion: o.promotion,
    status: o.status,
    dueAt: o.due_at,
  });
  const [previous] =
    await sql`SELECT id,number,total_cents,discount_cents,(SELECT name FROM promotions WHERE id=promotion_id) AS promotion,status,due_at,request_hash FROM orders WHERE idempotency_key=${input.key} AND tenant_id=${tenantId()}`;
  if (previous) {
    if (previous.request_hash !== hash) return refuse(res, 409, 'Idempotency conflict');
    res.setHeader('X-Idempotency-Replayed', 'true');
    return res.json(receipt(previous));
  }
  if (!(await limit(input.mode === 'table' ? 'tableOrder' : 'orderCreate'))) return;

  const now = new Date();
  const shop = await readShop();
  if (input.mode === 'table' && !shop.tableOrders) return refuse(res, 409, 'Table orders are off', 'table-off');
  const area = input.mode === 'delivery' && shop.delivery ? areaOf(shop.deliveryAreas, input.zip) : undefined;
  if (input.mode === 'delivery' && !area)
    return refuse(res, 409, 'No delivery to this address', shop.delivery && shop.deliveryAreas.length ? 'delivery-area' : 'delivery-off');
  const onTheWay = area?.minutes ?? 0;
  const table = input.mode === 'booking' ? await tableToCookFor(input.booking, now) : undefined;
  if (input.mode === 'booking' && !table) return refuse(res, 409, 'Booking is not open for dishes', 'booking');
  const requested = table?.reserved_at ?? ('pickupAt' in input && input.pickupAt ? new Date(input.pickupAt) : null);
  if (table) {
    if (!shop.accepting) return refuse(res, 409, 'Not accepting orders', 'off');
  } else if (requested) {
    if (!pickupOffered(withDriver(shop, onTheWay), requested, now)) return refuse(res, 409, 'Pickup time unavailable', 'pickup-time');
  } else {
    const closed = closedReason(shop, now);
    if (closed) return refuse(res, 409, 'Not accepting orders', closed);
  }

  const priced = await priceItems(res, input.items, requested ?? now);
  if (!priced) return;

  const { name, phone } = table ?? input;
  const orderMode = table || input.mode === 'table' ? 'table' : area ? 'delivery' : 'pickup';
  const basket = { ...berlinParts(now), orderMode, lines: priced.basket } as const;
  const promos = await promotionsFor(phone || null, await activePromotions());
  let best = pickAutoPromotion(promos, basket);
  if (input.coupon) {
    const coupon = redeemCoupon(promos, input.coupon, basket);
    if ('error' in coupon) return refuseCoupon(res, coupon);
    if (!best || coupon.discountCents >= best.discountCents) best = coupon; // one discount per order: the better one
  }

  const discount = best?.discountCents ?? 0;
  const subtotal = subtotalOf(priced.basket);
  if (area && subtotal < area.minOrderCents)
    return refuse(res, 409, 'Below the minimum order value', 'delivery-minimum', { minOrderCents: area.minOrderCents });
  const fee = area ? feeFor(area, subtotal) : null;
  const total = subtotal - discount + (fee ?? 0);
  // A price went up or an offer ended while the page was open: the guest has to see the new total before paying it.
  if (expectedCents !== undefined && total > expectedCents)
    return refuse(res, 409, 'Total has changed', 'total', { totalCents: total });

  const id = randomUUID();
  const [{ last }] =
    await sql`SELECT MAX(number) AS last FROM orders WHERE tenant_id=${tenantId()} AND created_at>=${berlinDayRangeUtc(berlinDate(now)).start}`;
  // Dishes for a table nobody has confirmed yet wait for that answer.
  const accepted = shop.autoAccept && (!table || table.status === 'confirmed');
  const due = accepted ? readyBy(requested, onTheWay, shop.preparationMinutes, now) : null;
  const address = input.mode === 'delivery' && area ? addressLines(input, area) : input.address;
  await insertOnce`INSERT INTO orders(id,number,idempotency_key,request_hash,customer_name,phone,address,table_number,note,items,total_cents,discount_cents,promotion_id,status,created_at,requested_at,accepted_at,due_at,reservation_id,delivery_fee_cents,delivery_minutes,tenant_id) VALUES(${id},${Number(last ?? 0) + 1},${input.key},${hash},${name},${phone},${address},${input.tableNumber ?? null},${input.note},${JSON.stringify(priced.lines)},${total},${discount},${best?.promo.id ?? null},${accepted ? 'PREPARING' : 'NEW'},${now},${requested},${accepted ? now : null},${due},${table?.id ?? null},${fee},${onTheWay},${tenantId()})`;
  const [row] =
    await sql`SELECT id,number,total_cents,discount_cents,(SELECT name FROM promotions WHERE id=promotion_id) AS promotion,status,due_at,request_hash FROM orders WHERE idempotency_key=${input.key} AND tenant_id=${tenantId()}`;
  if (row.request_hash !== hash) return refuse(res, 409, 'Idempotency conflict');
  if (row.id !== id) res.setHeader('X-Idempotency-Replayed', 'true');
  else {
    if (best) await countPromotion(best.promo.id, 1);
    await countStep('order');
  }
  return res.status(201).json(receipt(row));
};

// Public order lookup by UUID (the id acts as an unguessable access token). No PII is returned.
const lookupOrder: Route = async (req, res, { limit }) => {
  const parsed = z.uuid().safeParse(req.query.id);
  if (!parsed.success) return refuse(res, 400, 'Invalid order ID');
  if (!(await limit('orderLookup'))) return;
  const [o] =
    await sql`SELECT id,number,items,total_cents,discount_cents,(SELECT name FROM promotions WHERE id=promotion_id) AS promotion,status,table_number,(SELECT party_size FROM reservations WHERE id=reservation_id) AS guests,delivery_fee_cents,delivery_minutes,left_at,created_at,requested_at,due_at,cancel_reason FROM orders WHERE id=${parsed.data} AND tenant_id=${tenantId()}`;
  if (!o) return refuse(res, 404, 'Order not found');
  return res.json({
    id: o.id,
    number: o.number,
    status: o.status,
    totalCents: Number(o.total_cents),
    discountCents: Number(o.discount_cents),
    promotion: o.promotion,
    tableNumber: o.table_number,
    guests: o.guests,
    createdAt: o.created_at,
    requestedAt: o.requested_at,
    dueAt: o.due_at,
    ...(o.delivery_fee_cents === null ? {} : { deliveryFeeCents: Number(o.delivery_fee_cents), deliveryMinutes: Number(o.delivery_minutes), leftAt: o.left_at }),
    cancelReason: o.cancel_reason,
    items: (o.items as Line[]).map((x) => ({
      name: x.name,
      quantity: Number(x.quantity),
      options: (x.options ?? []).map((option) => option.name),
    })),
  });
};

/** Times a guest may choose: to come and collect or, with a postcode, for the driver to arrive. */
const pickupTimes: Route = async (req, res) => {
  const shop = await readShop();
  if (req.query.zip === undefined) return res.json({ days: pickupDays(shop) });
  const area = shop.delivery ? areaOf(shop.deliveryAreas, String(req.query.zip)) : undefined;
  return res.json({ days: area ? pickupDays(withDriver(shop, area.minutes)) : [] });
};

const refuseCoupon = (res: VercelResponse, problem: Exclude<ReturnType<typeof redeemCoupon>, Offer>) =>
  refuse(res, 400, 'Coupon not valid', 'coupon-' + problem.error, {
    minOrderCents: problem.error === 'minimum' ? problem.minOrderCents : undefined,
  });

/** A preview for the basket. The order itself checks the code again, then with the guest's phone number. */
const checkCoupon: Route = async (req, res, { limit }) => {
  if (!(await limit('couponCheck'))) return;
  const parsed = couponInput.safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Coupon not valid', 'coupon-invalid');
  const { code, items, mode, pickupAt } = parsed.data;
  const priced = await priceItems(res, items, pickupAt ? new Date(pickupAt) : new Date());
  if (!priced) return;
  const result = redeemCoupon(await activePromotions(), code, { ...berlinParts(), orderMode: mode, lines: priced.basket });
  if ('error' in result) return refuseCoupon(res, result);
  return res.json({ name: result.promo.name, discountCents: result.discountCents });
};

// Every open order, however old (a pickup may be planned days ahead), plus the latest 200.
const listOrders: Route = async (req, res) =>
  sendPolled(
    req,
    res,
    await sql`SELECT id,number,customer_name,phone,address,table_number AS "tableNumber",(SELECT party_size FROM reservations WHERE id=reservation_id) AS guests,note,items,total_cents,discount_cents,(SELECT name FROM promotions WHERE id=promotion_id) AS promotion,status,delivery_fee_cents,delivery_minutes,left_at,created_at,requested_at,accepted_at,due_at,cancel_reason FROM orders WHERE tenant_id=${tenantId()} AND (status IN ('NEW','PREPARING','READY') OR id IN (SELECT id FROM orders WHERE tenant_id=${tenantId()} ORDER BY created_at DESC LIMIT 200)) ORDER BY created_at DESC`,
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
    /** The driver has left with it. */
    left: z.literal(true).optional(),
  })
  .refine((x) => (x.left ? !x.status && !x.minutes : x.status || x.minutes));

export async function moveOrder(change: z.infer<typeof orderPatch>, now = new Date()) {
  const [order] =
    await sql`SELECT status,requested_at,accepted_at,due_at,cancel_reason,promotion_id,reservation_id,delivery_fee_cents,delivery_minutes,left_at FROM orders WHERE id=${change.id} AND tenant_id=${tenantId()}`;
  if (!order) return 'missing' as const;
  if (change.from && change.from !== order.status) return 'stale' as const;
  // Only what is being made or ready can be taken along.
  if (change.left && (order.delivery_fee_cents === null || !['PREPARING', 'READY'].includes(order.status))) return 'stale' as const;
  const status = change.left ? 'READY' : (change.status ?? order.status);
  const waiting = status === 'NEW';
  const { preparationMinutes } = await readShop();
  const accepted = waiting ? null : (order.accepted_at ?? (status === 'CANCELLED' ? null : now));
  const due = waiting
    ? null
    : change.minutes
      ? new Date(+now + change.minutes * MINUTE)
      : (order.due_at ??
        (status === 'CANCELLED' ? null : readyBy(order.requested_at, Number(order.delivery_minutes), preparationMinutes, now)));
  const left = change.left ? now : ['READY', 'DONE'].includes(status) ? order.left_at : null;
  const reason = status === 'CANCELLED' ? (change.reason ?? order.cancel_reason) : '';
  await sql`UPDATE orders SET status=${status},accepted_at=${accepted},due_at=${due},left_at=${left},cancel_reason=${reason} WHERE id=${change.id} AND tenant_id=${tenantId()}`;
  const refused = status === 'CANCELLED';
  // Whoever cooks for a table means to have the guests: the booking is confirmed with its dishes.
  if (order.reservation_id && !waiting && !refused)
    await sql`UPDATE reservations SET status='confirmed' WHERE id=${order.reservation_id} AND status='pending' AND tenant_id=${tenantId()}`;
  if (refused !== (order.status === 'CANCELLED')) await countPromotion(order.promotion_id, refused ? -1 : 1);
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
