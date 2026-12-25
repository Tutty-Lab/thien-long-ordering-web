import { z } from 'zod';
export const reportQuery = z
  .object({ from: z.iso.date(), to: z.iso.date(), granularity: z.enum(['day', 'week', 'month']).default('day') })
  .refine((r) => r.from <= r.to && Date.parse(r.to) - Date.parse(r.from) < 366 * 86400000);
type Input = z.infer<typeof reportQuery>;
type Order = {
  created_at: Date | string;
  status: string;
  total_cents: number;
  items: { id?: string; name: string; quantity: number; unitCents: number }[];
};
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' });
const hour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' });
function period(date: string, grain: Input['granularity']) {
  if (grain === 'day') return date;
  if (grain === 'month') return date.slice(0, 7);
  const monday = new Date(date);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}
export function summarize(
  query: Input,
  orders: Order[],
  reservations = { total: 0, confirmed: 0 },
  forms = { new: 0 },
  /** How far guests came on the ordering page, counted since the day `since`. */
  path = { since: null as string | null, menu: 0, basket: 0, checkout: 0, order: 0 },
) {
  const { from, to, granularity } = query;
  const periods = new Map<string, { period: string; orders: number; revenueCents: number }>();
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const key = period(new Date(t).toISOString().slice(0, 10), granularity);
    periods.set(key, { period: key, orders: 0, revenueCents: 0 });
  }
  let revenueCents = 0,
    orderCount = 0;
  const items = new Map<string, { id: string; name: string; qty: number; revenueCents: number }>();
  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0 })),
    byStatus: Record<string, number> = {};
  for (const o of orders) {
    const date = new Date(o.created_at),
      local = day.format(date);
    if (local < from || local > to) continue;
    const bucket = periods.get(period(local, granularity))!;
    orderCount++;
    bucket.orders++;
    byHour[Number(hour.format(date))].orders++;
    byStatus[o.status] = (byStatus[o.status] || 0) + 1;
    if (o.status !== 'DONE') continue;
    revenueCents += Number(o.total_cents);
    bucket.revenueCents += Number(o.total_cents);
    for (const line of o.items) {
      const id = line.id || line.name,
        item = items.get(id) ?? { id, name: line.name, qty: 0, revenueCents: 0 };
      item.qty += line.quantity;
      item.revenueCents += line.unitCents * line.quantity;
      items.set(id, item);
    }
  }
  return {
    revenueCents,
    orderCount,
    avgOrderCents: byStatus.DONE ? Math.round(revenueCents / byStatus.DONE) : 0,
    completionRate: (byStatus.DONE || 0) / (orderCount || 1),
    cancelRate: (byStatus.CANCELLED || 0) / (orderCount || 1),
    byPeriod: Array.from(periods.values()),
    topItems: Array.from(items.values())
      .sort((a, b) => b.qty - a.qty || b.revenueCents - a.revenueCents)
      .slice(0, 10),
    byStatus,
    byHour,
    reservations,
    forms,
    path,
  };
}
