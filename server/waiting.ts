import { sql } from './db.js';
import { closedReason, opensAt, type OrderingRules } from './ordering.js';
import { at, euro, type News } from './push.js';
import { toShop } from './shop.js';

// An order nobody answers. The shop's phones ring every minute; after a while the platform's operator hears about it as
// well and can call the shop; in the end the guest is told that nobody answered instead of waiting for good.

const MINUTE = 60_000;
const RING = 15 * MINUTE;

/** What happens to an order until somebody answers it. */
export function deadlines(shop: OrderingRules & { answerMinutes: number }, created: Date, requested: Date | null) {
  // Placed for later while the shop is closed: nobody is there to answer before it opens.
  const opens = requested && closedReason(shop, created) ? opensAt(shop, created) : null;
  const from = opens ? Date.parse(opens) : +created;
  const start = requested ? +requested - shop.preparationMinutes * MINUTE : 0; // of cooking
  const rings = [from, start - RING];
  const end = shop.answerMinutes ? Math.max(from + shop.answerMinutes * MINUTE, start) : Infinity;
  const ringing = (now: number) => rings.some((ring) => now >= ring && now < ring + RING);
  return {
    /** The phones ring at first, and once more before the kitchen has to start. */
    ringing,
    /** The operator is told. This falls into the time of ringing, so `next` need not mention it. */
    escalate: Math.max(from + 5 * MINUTE, start - 10 * MINUTE),
    /** The guest is told that nobody answered; never, if the shop wants it that way. */
    end,
    /** When there is something to do again. */
    next: (now: number) =>
      now >= end ? now : ringing(now) ? now + MINUTE : Math.min(...[...rings, end].filter((time) => time > now)),
  };
}

async function waiting() {
  const rows: Record<string, any>[] =
    await sql`SELECT o.id,o.tenant_id,o.promotion_id,o.number,o.total_cents,o.created_at,o.requested_at,o.delivery_minutes,o.escalated_at,s.name,s.phone,s.accepting,s.accept_schedule AS "acceptSchedule",s.paused_until,s.holidays,s.preparation_minutes,s.answer_minutes FROM orders o JOIN restaurant_settings s ON s.tenant_id=o.tenant_id WHERE o.status='NEW' ORDER BY o.created_at`;
  return rows.map((o) => ({
    id: String(o.id),
    tenant: String(o.tenant_id),
    promotion: o.promotion_id as string | null,
    label: `#${o.number} · ${euro(Number(o.total_cents))}`,
    created: o.created_at as Date,
    requested: o.requested_at as Date | null,
    escalated: !!o.escalated_at,
    name: String(o.name),
    phone: String(o.phone),
    // A driver needs the food earlier than the guest does.
    ...deadlines(toShop(o), o.created_at, o.requested_at && new Date(+o.requested_at - o.delivery_minutes * MINUTE)),
  }));
}
type Order = Awaited<ReturnType<typeof waiting>>[number];
const byShop = (orders: Order[]) => [...Map.groupBy(orders, (o) => o.tenant).values()];

/** Gives up on orders whose time is over, and says who has to hear what now. */
export async function watch(now = Date.now()): Promise<News[]> {
  const orders = await waiting();
  const open = orders.filter((o) => now < o.end);
  const news: News[] = [];
  const tell = (tenant: string | null, title: string, body: string) =>
    news.push({ tenant, message: { page: tenant ? 'orders' : 'superadmin', title, body } });
  const wait = ([o]: Order[]) =>
    o.requested ? `Hẹn ${at(o.requested, true)}.` : `Khách đã chờ ${Math.round((now - +o.created) / MINUTE)} phút.`;
  const call = ([o]: Order[]) => (o.phone ? ` Gọi ${o.phone}.` : '');

  for (const missed of byShop(orders.filter((o) => now >= o.end))) {
    for (const o of missed) {
      await sql`UPDATE orders SET status='CANCELLED',cancel_reason='no-answer' WHERE id=${o.id}`;
      if (o.promotion) await sql`UPDATE promotions SET used=used-1 WHERE id=${o.promotion}`;
    }
    const [{ tenant, name, label }] = missed;
    tell(tenant, missed.length > 1 ? `Lỡ ${missed.length} đơn` : `Lỡ đơn ${label}`, 'Không ai nhận nên khách đã được báo. Chạm để xem và gọi lại.');
    tell(null, `${name}: lỡ ${missed.length} đơn`, wait(missed) + call(missed));
  }
  for (const ringing of byShop(open.filter((o) => o.ringing(now))))
    tell(ringing[0].tenant, `${ringing.length} đơn đang chờ bạn nhận`, wait(ringing) + ' Chạm để nhận đơn.');
  for (const late of byShop(open.filter((o) => !o.escalated && now >= o.escalate))) {
    for (const o of late) await sql`UPDATE orders SET escalated_at=${new Date(now)} WHERE id=${o.id}`;
    tell(null, `${late[0].name}: ${late.length} đơn chưa ai nhận`, wait(late) + call(late));
  }
  return news;
}

/** When to look again; null while no order waits. */
export async function nextWatch(now = Date.now()) {
  const next = Math.min(...(await waiting()).map((o) => o.next(now)));
  return Number.isFinite(next) ? next : null;
}

/** Shops with guests waiting for an answer right now, for the operator's page. */
export async function waitingShops(now = Date.now()) {
  return byShop((await waiting()).filter((o) => now >= o.escalate)).map((orders) => {
    const [{ tenant, name, phone, created, requested }] = orders;
    return { id: tenant, name, phone, orders: orders.length, since: created, requested };
  });
}
