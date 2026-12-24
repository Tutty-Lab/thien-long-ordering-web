import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { sql, transaction } from './db.js';
import { tenantId } from './tenant.js';
import { ApiError, found, type Route } from './feature-types.js';
import { holidayOn } from './ordering.js';
import { readShop } from './shop.js';
import { berlinDayRangeUtc, berlinParts } from './promotions.js';
import { settingsInput, bookingInput, bookingStatus, type Settings, type Slots } from './reservations-contract.js';
export const dayOf = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
export function dateRange(from: unknown, to: unknown) {
  const a = z.iso.date().parse(from),
    b = z.iso.date().parse(to);
  if (a > b || Date.parse(b) - Date.parse(a) >= 366 * 86400000) throw new ApiError(400, 'Chọn kỳ tối đa 366 ngày');
  return { start: berlinDayRangeUtc(a).start, end: berlinDayRangeUtc(b).end };
}
const mins = (time: string) => +time.slice(0, 2) * 60 + +time.slice(3);
export function slots(s: Settings, date: string, used: Map<number, number>, now = new Date()): Slots {
  if (!s.reservations_enabled) throw new ApiError(403, 'Đặt bàn đang tắt');
  const today = dayOf(now),
    lastDate = new Date(Date.parse(today) + 86400000 * s.window_days).toISOString().slice(0, 10);
  const result: Slots = { max_party: s.max_party, lastDate, slots: [] };
  if (date < today || date > lastDate) return result;
  const { start, end } = berlinDayRangeUtc(date),
    windows = s.schedule[berlinParts(start).day];
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  for (let t = +start; t < +end; t += 60000) {
    if (t < +now + s.lead_minutes * 60000) continue;
    const time = clock.format(t),
      minute = mins(time);
    if (!windows.some(([a, b]) => time >= a && time < b && (minute - mins(a)) % s.slot_minutes === 0)) continue;
    const remaining =
      s.capacity_per_slot === null ? s.max_party : Math.min(s.max_party, s.capacity_per_slot - (used.get(t) || 0));
    if (remaining > 0) result.slots.push({ time, at: new Date(t).toISOString(), remaining });
  }
  return result;
}
async function availability(s: Settings, date: string) {
  const { start, end } = berlinDayRangeUtc(date);
  const rows =
    await sql`SELECT reserved_at,SUM(party_size) AS guests FROM reservations WHERE reserved_at>=${start} AND reserved_at<${end} AND status IN ('pending','confirmed','seated') AND tenant_id=${tenantId()} GROUP BY reserved_at`;
  const day = slots(
    s,
    date,
    new Map(rows.map((r: { reserved_at: Date; guests: number }) => [+new Date(r.reserved_at), Number(r.guests)])),
  );
  return holidayOn((await readShop()).holidays, date) ? { ...day, slots: [] } : day;
}
const settings = async () => settingsInput.parse((await sql`SELECT reservations_enabled,slot_minutes,max_party,lead_minutes,window_days,capacity_per_slot,schedule FROM reservation_settings WHERE tenant_id=${tenantId()}`)[0]);
const locked = async () =>
  settingsInput.parse((await sql`SELECT reservations_enabled,slot_minutes,max_party,lead_minutes,window_days,capacity_per_slot,schedule FROM reservation_settings WHERE tenant_id=${tenantId()} FOR UPDATE`)[0]);
export const reservations: Route = async ({ query: q, method, body }, res) => {
  if (q.action === 'admin-reservation-settings') {
    if (method === 'GET') return res.json(await settings());
    if (method === 'PUT') {
      const s = settingsInput.parse(body);
      await sql`UPDATE reservation_settings SET reservations_enabled=${s.reservations_enabled},slot_minutes=${s.slot_minutes},max_party=${s.max_party},lead_minutes=${s.lead_minutes},window_days=${s.window_days},capacity_per_slot=${s.capacity_per_slot},schedule=${JSON.stringify(s.schedule)} WHERE tenant_id=${tenantId()}`;
      return res.json(s);
    }
  } else if (q.action === 'reservation-availability') {
    if (method === 'GET') return res.json(await availability(await settings(), z.iso.date().parse(q.date)));
  } else if (q.action === 'reservations') {
    if (method !== 'POST') return;
    const result = await transaction(async () => {
      // Serialize capacity checks and reactivations on the single restaurant settings row.
      const s = await locked();
      if (!s.reservations_enabled) throw new ApiError(403, 'Đặt bàn đang tắt');
      const x = bookingInput.parse(body),
        hash = createHash('sha256').update(JSON.stringify(x)).digest('hex');
      const [existing] = await sql`SELECT id,request_hash FROM reservations WHERE idempotency_key=${x.key} AND tenant_id=${tenantId()}`;
      if (existing) {
        if (existing.request_hash !== hash) throw new ApiError(409, 'Yêu cầu đã thay đổi');
        return { id: existing.id, created: false };
      }
      const date = new Date(x.reserved_at),
        id = randomUUID();
      const available = await availability(s, dayOf(date));
      if (!available.slots.some((t) => Date.parse(t.at) === +date && t.remaining >= x.party_size))
        throw new ApiError(409, 'Khung giờ không còn chỗ');
      await sql`INSERT INTO reservations(id,idempotency_key,request_hash,name,phone,email,party_size,reserved_at,note,tenant_id) VALUES(${id},${x.key},${hash},${x.name},${x.phone},${x.email ?? null},${x.party_size},${date},${x.note},${tenantId()})`;
      return { id, created: true };
    });
    return res.status(result.created ? 201 : 200).json({ id: result.id });
  } else if (method === 'GET') {
    const { start, end } = dateRange(q.from, q.to);
    const status = bookingStatus.optional().parse(q.status);
    const rows =
      await sql`SELECT id,name,phone,email,party_size,reserved_at,note,status,source,created_at FROM reservations WHERE reserved_at>=${start} AND reserved_at<${end} AND tenant_id=${tenantId()} ORDER BY reserved_at`;
    return res.json(status ? rows.filter((x: { status: string }) => x.status === status) : rows);
  } else if (method === 'PATCH') {
    const id = z.uuid().parse(q.id),
      status = bookingStatus.parse(body.status);
    await transaction(async () => {
      const s = await locked();
      const row = found((await sql`SELECT * FROM reservations WHERE id=${id} AND tenant_id=${tenantId()} FOR UPDATE`)[0]);
      if (
        ['cancelled', 'no_show'].includes(row.status) &&
        !['cancelled', 'no_show'].includes(status) &&
        s.capacity_per_slot !== null
      ) {
        const [total] =
          await sql`SELECT SUM(party_size) AS guests FROM reservations WHERE reserved_at=${row.reserved_at} AND status IN ('pending','confirmed','seated') AND tenant_id=${tenantId()}`;
        if (Number(total.guests) + row.party_size > s.capacity_per_slot) throw new ApiError(409, 'Đã hết chỗ');
      }
      await sql`UPDATE reservations SET status=${status} WHERE id=${id} AND tenant_id=${tenantId()}`;
    });
    return res.json({ ok: true });
  }
};
