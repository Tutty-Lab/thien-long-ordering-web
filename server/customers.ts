// Who orders and books at a shop. The list is put together from the orders and bookings themselves, so there is no
// second copy of a guest's data to keep up to date, or to forget when somebody asks to be deleted.
import { z } from 'zod';
import type { VercelRequest, VercelResponse } from '../api/index.js';
import { phoneKey } from './contracts.js';
import { sql, transaction } from './db.js';
import { refuse } from './errors.js';
import { tenantId } from './tenant.js';

type Route = (req: VercelRequest, res: VercelResponse) => Promise<unknown>;
type Customer = { phone: string; name: string; last_at: Date; orders: number; total_cents: number; bookings: number };

/** One row for every way a number was typed, with the name given last. Refused orders and cancelled bookings count for nothing. */
const asTyped = async (): Promise<Customer[]> => [
  ...(await sql`SELECT phone,customer_name AS name,max(created_at) AS last_at,sum(status<>'CANCELLED') AS orders,sum(CASE WHEN status='CANCELLED' THEN 0 ELSE total_cents END) AS total_cents,0 AS bookings FROM orders WHERE phone<>'' AND tenant_id=${tenantId()} GROUP BY phone`),
  ...(await sql`SELECT phone,name,max(created_at) AS last_at,0 AS orders,0 AS total_cents,sum(status NOT IN ('cancelled','no_show')) AS bookings FROM reservations WHERE phone<>'' AND tenant_id=${tenantId()} GROUP BY phone`),
];

const list: Route = async (_req, res) => {
  const customers = new Map<string, Customer>();
  for (const row of (await asTyped()).sort((a, b) => +b.last_at - +a.last_at)) {
    const key = phoneKey(row.phone), known = customers.get(key);
    if (known)
      for (const field of ['orders', 'total_cents', 'bookings'] as const) known[field] += row[field];
    else customers.set(key, row);
  }
  return res.json([...customers.values()]);
};

/** Takes name, number, address and notes off everything a guest has ordered or booked. The figures of the shop stay as they are. */
const erase: Route = async (req, res) => {
  const parsed = z.object({ phone: z.string().min(1).max(40) }).strict().safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Invalid phone');
  const same = (await asTyped()).map((x) => x.phone).filter((x) => phoneKey(x) === phoneKey(parsed.data.phone));
  if (!same.length) return res.status(404).json({ ok: false });
  const phones = JSON.stringify(same);
  const [open] =
    await sql`SELECT 1 FROM orders WHERE status IN ('NEW','PREPARING','READY') AND phone IN (SELECT value FROM json_each(${phones})) AND tenant_id=${tenantId()} UNION SELECT 1 FROM reservations WHERE status IN ('pending','confirmed','seated') AND reserved_at>=${new Date()} AND phone IN (SELECT value FROM json_each(${phones})) AND tenant_id=${tenantId()}`;
  if (open) return refuse(res, 409, 'An order or booking of this guest is still open', 'open');
  await transaction(async () => {
    await sql`UPDATE orders SET customer_name='',phone='',address='',note='',request_hash='',items=(SELECT json_group_array(json_remove(value,'$.note')) FROM json_each(items)) WHERE phone IN (SELECT value FROM json_each(${phones})) AND tenant_id=${tenantId()}`;
    await sql`UPDATE reservations SET name='',phone='',email=NULL,note='',request_hash='' WHERE phone IN (SELECT value FROM json_each(${phones})) AND tenant_id=${tenantId()}`;
  });
  return res.json({ ok: true });
};

/** The shop's guests, for its owner only. The caller has already authenticated `admin-*` actions. */
export async function customers(req: VercelRequest, res: VercelResponse): Promise<boolean> {
  if (req.query.action !== 'admin-customers') return false;
  const route = { GET: list, DELETE: erase }[req.method ?? ''];
  if (!route) return false;
  await route(req, res);
  return true;
}
