// The promotions of one shop: what the owner sets up and what guests get to see. What a promotion is worth for a
// basket is worked out in promotions.ts.
import { z } from 'zod';
import type { VercelRequest, VercelResponse } from '../api/index.js';
import { promotionInput, type PromotionInput } from './admin-contracts.js';
import { rowId } from './contracts.js';
import { insertOnce, sql } from './db.js';
import { refuse } from './errors.js';
import { berlinParts, isOnDate, type Promotion } from './promotions.js';
import { tenantId } from './tenant.js';

type Route = (req: VercelRequest, res: VercelResponse) => Promise<unknown>;

/** Everything switched on and not used up. The dates and hours are looked at with the basket. */
export const activePromotions = async (): Promise<Promotion[]> =>
  sql`SELECT id,name,description,type,percent,amount_cents,min_order_cents,dishes,categories,order_mode AS "orderMode",customer,once_per_customer AS "oncePerCustomer",display,days,from_time AS "fromTime",to_time AS "toTime",starts_on AS "startsOn",ends_on AS "endsOn",coupon FROM promotions WHERE active=true AND (max_uses IS NULL OR used<max_uses) AND tenant_id=${tenantId()}`;

/** A refused order gives its promotion back, one that is taken up again after all uses it again. */
export async function countPromotion(id: string | null, by: 1 | -1) {
  if (id) await sql`UPDATE promotions SET used=used+${by} WHERE id=${id} AND tenant_id=${tenantId()}`;
}

/** Follows a category that gets another name or, with null, disappears. */
export async function moveCategory(name: string, newName: string | null) {
  const rows: Pick<Promotion, 'id' | 'categories'>[] =
    await sql`SELECT id,categories FROM promotions WHERE tenant_id=${tenantId()}`;
  for (const { id, categories } of rows)
    if (categories.includes(name)) {
      const next = categories.flatMap((x) => (x !== name ? x : (newName ?? [])));
      await sql`UPDATE promotions SET categories=${JSON.stringify(next)} WHERE id=${id} AND tenant_id=${tenantId()}`;
    }
}

/** A guest sees what runs without a code, also what depends on who orders: the page then only names it. */
const listForGuests: Route = async (_req, res) => {
  const { date } = berlinParts();
  return res.json((await activePromotions()).filter((x) => !x.coupon && isOnDate(x, date)));
};

const listForOwner: Route = async (_req, res) =>
  res.json(
    await sql`SELECT id,name,description,type,percent,amount_cents,min_order_cents,dishes,categories,order_mode AS "orderMode",customer,once_per_customer AS "oncePerCustomer",display,days,from_time AS "fromTime",to_time AS "toTime",starts_on AS "startsOn",ends_on AS "endsOn",max_uses AS "maxUses",coupon,active,used FROM promotions WHERE tenant_id=${tenantId()} ORDER BY created_at DESC`,
  );

const exists = async (id: string) =>
  (await sql`SELECT 1 FROM promotions WHERE id=${id} AND tenant_id=${tenantId()}`).length > 0;

/** The dishes and categories that are still on the shop's menu: one may have gone while the owner was typing. */
async function onMenu({ dishes, categories }: PromotionInput) {
  const known: { id: string; category: string }[] =
    await sql`SELECT id,category FROM menu_items WHERE tenant_id=${tenantId()}`;
  const ids = new Set(known.map((x) => x.id));
  const names = new Set(known.map((x) => x.category));
  return {
    dishes: [...new Set(dishes)].filter((x) => ids.has(x)),
    categories: [...new Set(categories)].filter((x) => names.has(x)),
  };
}

const save: Route = async (req, res) => {
  const parsed = promotionInput.safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Invalid promotion');
  const x = parsed.data;
  const { dishes, categories } = await onMenu(x);
  if (x.dishes.length + x.categories.length && !(dishes.length + categories.length))
    return refuse(res, 400, 'Dishes no longer on the menu', 'dishes');
  if (req.method === 'POST') {
    const { affectedRows } =
      await insertOnce`INSERT INTO promotions(id,name,description,type,percent,amount_cents,min_order_cents,dishes,categories,order_mode,customer,once_per_customer,display,days,from_time,to_time,starts_on,ends_on,max_uses,coupon,active,tenant_id) VALUES(${x.id},${x.name},${x.description},${x.type},${x.percent},${x.amount_cents},${x.min_order_cents},${JSON.stringify(dishes)},${JSON.stringify(categories)},${x.orderMode},${x.customer},${x.oncePerCustomer},${x.display},${JSON.stringify(x.days)},${x.fromTime},${x.toTime},${x.startsOn},${x.endsOn},${x.maxUses},${x.coupon},${x.active},${tenantId()})`;
    return res.status(affectedRows ? 201 : 409).json({ ok: !!affectedRows });
  }
  if (!(await exists(x.id))) return res.status(404).json({ ok: false });
  await sql`UPDATE promotions SET name=${x.name},description=${x.description},type=${x.type},percent=${x.percent},amount_cents=${x.amount_cents},min_order_cents=${x.min_order_cents},dishes=${JSON.stringify(dishes)},categories=${JSON.stringify(categories)},order_mode=${x.orderMode},customer=${x.customer},once_per_customer=${x.oncePerCustomer},display=${x.display},days=${JSON.stringify(x.days)},from_time=${x.fromTime},to_time=${x.toTime},starts_on=${x.startsOn},ends_on=${x.endsOn},max_uses=${x.maxUses},coupon=${x.coupon},active=${x.active} WHERE id=${x.id} AND tenant_id=${tenantId()}`;
  return res.json({ ok: true });
};

const toggle: Route = async (req, res) => {
  const parsed = z.object({ id: rowId, active: z.boolean() }).strict().safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Invalid toggle');
  const { id, active } = parsed.data;
  if (!(await exists(id))) return res.status(404).json({ ok: false });
  await sql`UPDATE promotions SET active=${active} WHERE id=${id} AND tenant_id=${tenantId()}`;
  return res.json({ ok: true });
};

const remove: Route = async (req, res) => {
  const parsed = z.object({ id: rowId }).strict().safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Invalid promotion');
  const { affectedRows } = await sql`DELETE FROM promotions WHERE id=${parsed.data.id} AND tenant_id=${tenantId()}`;
  return res.status(affectedRows ? 200 : 404).json({ ok: !!affectedRows });
};

const routes: Record<string, Partial<Record<string, Route>>> = {
  promotions: { GET: listForGuests },
  'admin-promotions': { GET: listForOwner, POST: save, PUT: save, PATCH: toggle, DELETE: remove },
};

/** Promotion endpoints, public and admin. The caller has already authenticated `admin-*` actions. */
export async function promotions(req: VercelRequest, res: VercelResponse): Promise<boolean> {
  const action = String(req.query.action || '');
  const route = Object.hasOwn(routes, action) ? routes[action][req.method ?? ''] : undefined;
  if (!route) return false;
  await route(req, res);
  return true;
}
