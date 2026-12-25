import {
  berlinDayRangeUtc,
  berlinOffsetMinutes,
  berlinParts,
  isAcceptingNow,
  type AcceptWindow,
} from './promotions.js';

// When a shop takes orders, and which pickup times a guest may choose. Pure rules, no database.
// Every wall-clock time is Europe/Berlin, like the rest of the ordering logic.

export type Holiday = { from: string; to: string; note: string };
export type OrderingRules = {
  accepting: boolean;
  acceptSchedule: AcceptWindow[][] | null;
  /** ISO instant until which the shop paused ordering, or null. */
  pausedUntil: string | null;
  holidays: Holiday[];
  preparationMinutes: number;
  /** How many calendar days a guest may choose a pickup time in, today included. 0 = as soon as possible only. */
  orderAhead: number;
};
export type ClosedReason = 'off' | 'paused' | 'holiday' | 'hours';

const DAY = 86_400_000;
const MINUTE = 60_000;
const SLOT_MINUTES = 15;

export const berlinDate = (at: Date) => at.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const weekdayOf = (date: string) => (new Date(date).getUTCDay() + 6) % 7; // Monday = 0
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

export const holidayOn = (holidays: Holiday[], date: string) =>
  holidays.find((h) => date >= h.from && date <= h.to);

/** Why the shop cannot take an order right now, or null when it can. */
export function closedReason(rules: OrderingRules, now = new Date()): ClosedReason | null {
  if (!rules.accepting) return 'off';
  if (rules.pausedUntil && Date.parse(rules.pausedUntil) > +now) return 'paused';
  if (holidayOn(rules.holidays, berlinDate(now))) return 'holiday';
  return isAcceptingNow({ accepting: true, acceptSchedule: rules.acceptSchedule }, berlinParts(now)) ? null : 'hours';
}

type Day = { start: Date; end: Date };
/** The instant of a wall-clock minute on a Berlin calendar day; null inside the skipped hour in spring. */
function instantOn({ start, end }: Day, minute: number): Date | null {
  const guess = new Date(+start + minute * MINUTE);
  if (+end - +start === DAY) return guess; // every day but the two on which the clocks change
  const at = new Date(+guess + (berlinOffsetMinutes(start) - berlinOffsetMinutes(guess)) * MINUTE);
  return minutesOf(berlinParts(at).time) === minute % 1440 ? at : null;
}

/** Pickup times a guest may choose, by day. Without opening hours there is nothing to choose from. */
export function pickupDays(rules: OrderingRules, now = new Date()): { date: string; times: string[] }[] {
  if (!rules.accepting || !rules.orderAhead || !rules.acceptSchedule?.some((day) => day.length)) return [];
  const paused = rules.pausedUntil ? Date.parse(rules.pausedUntil) : 0;
  const earliest = Math.max(+now, paused) + rules.preparationMinutes * MINUTE;
  const today = berlinDate(now);
  const days: { date: string; times: string[] }[] = [];
  for (let i = 0; i < rules.orderAhead; i++) {
    const date = addDays(today, i);
    if (holidayOn(rules.holidays, date)) continue;
    const day = berlinDayRangeUtc(date);
    const times: string[] = [];
    for (const [from, to] of rules.acceptSchedule[weekdayOf(date)] ?? []) {
      // The kitchen starts when the window opens, so the first dish is ready one preparation time later.
      const first = Math.ceil((minutesOf(from) + rules.preparationMinutes) / SLOT_MINUTES) * SLOT_MINUTES;
      for (let minute = first; minute <= minutesOf(to); minute += SLOT_MINUTES) {
        const at = instantOn(day, minute);
        if (at && +at >= earliest) times.push(at.toISOString());
      }
    }
    if (times.length) days.push({ date, times });
  }
  return days;
}

/** A guest who chose the first free time still gets it when paying took a few minutes. */
const PICKUP_GRACE = 10 * MINUTE;
/** Whether a pickup time is on offer, or was a moment ago when the guest chose it. */
export const pickupOffered = (rules: OrderingRules, time: Date, now = new Date()) =>
  [now, new Date(+now - PICKUP_GRACE)].some((at) => pickupDays(rules, at).some((day) => day.times.includes(time.toISOString())));

/** When ordering opens again after a pause, a holiday or closing time. Null while the shop is switched off. */
export function opensAt(rules: OrderingRules, now = new Date()): string | null {
  if (!rules.accepting) return null;
  const from = Math.max(+now, rules.pausedUntil ? Date.parse(rules.pausedUntil) : 0);
  const today = berlinDate(new Date(from));
  for (let i = 0; i < 60; i++) {
    const date = addDays(today, i);
    if (holidayOn(rules.holidays, date)) continue;
    const day = berlinDayRangeUtc(date);
    const windows = rules.acceptSchedule?.length
      ? (rules.acceptSchedule[weekdayOf(date)] ?? []).map(([a, b]) => [
          instantOn(day, minutesOf(a)) ?? day.start,
          instantOn(day, minutesOf(b)) ?? day.end,
        ])
      : [[day.start, day.end]];
    for (const [opens, closes] of windows) {
      if (+closes > from) return new Date(Math.max(+opens, from)).toISOString();
    }
  }
  return null;
}
