import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closedReason, opensAt, pickupDays, pickupOffered, type OrderingRules } from '../server/ordering.js';
import { redeemCoupon, type Promotion } from '../server/promotions.js';
import { availabilityInput, restaurantInput, settingsPatch } from '../server/admin-contracts.js';
import { orderInput, phoneKey } from '../server/contracts.js';

const week = (...windows: [string, string][]) => Array(7).fill(windows);
const rules: OrderingRules = {
  accepting: true,
  acceptSchedule: week(['11:00', '15:00'], ['17:00', '22:00']),
  pausedUntil: null,
  holidays: [{ from: '2026-12-24', to: '2026-12-25', note: '' }],
  preparationMinutes: 20,
  orderAhead: 3,
};
const at = (iso: string) => new Date(iso);
const berlin = (iso: string) =>
  new Date(iso).toLocaleString('sv-SE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' });

test('closedReason: switch, pause, holiday, hours, in that order', () => {
  const noon = at('2026-12-22T11:00:00Z'); // 12:00 in Berlin
  assert.equal(closedReason(rules, noon), null);
  assert.equal(closedReason({ ...rules, accepting: false }, noon), 'off');
  assert.equal(closedReason({ ...rules, pausedUntil: '2026-12-22T11:30:00Z' }, noon), 'paused');
  assert.equal(closedReason({ ...rules, pausedUntil: '2026-12-22T10:30:00Z' }, noon), null);
  assert.equal(closedReason(rules, at('2026-12-24T11:00:00Z')), 'holiday');
  assert.equal(closedReason(rules, at('2026-12-22T15:00:00Z')), 'hours');
  // 23:30 UTC on the 23rd is already the 24th in Berlin.
  assert.equal(closedReason({ ...rules, acceptSchedule: null }, at('2026-12-23T23:30:00Z')), 'holiday');
});

test('opensAt skips the pause, closing time and holidays', () => {
  const opens = (r: OrderingRules, now: string) => {
    const iso = opensAt(r, at(now));
    return iso && berlin(iso);
  };
  assert.equal(opens(rules, '2026-12-22T15:00:00Z'), '2026-12-22 17:00');
  assert.equal(opens(rules, '2026-12-23T22:00:00Z'), '2026-12-26 11:00');
  assert.equal(opens({ ...rules, pausedUntil: '2026-12-22T11:30:00Z' }, '2026-12-22T11:00:00Z'), '2026-12-22 12:30');
  assert.equal(opens({ ...rules, pausedUntil: '2026-12-22T14:30:00Z' }, '2026-12-22T11:00:00Z'), '2026-12-22 17:00');
  assert.equal(opens({ ...rules, accepting: false }, '2026-12-22T11:00:00Z'), null);
});

test('pickupDays offers quarter hours the kitchen can keep', () => {
  const days = pickupDays(rules, at('2026-12-22T11:03:00Z')); // 12:03
  assert.deepEqual(days.map((d) => d.date), ['2026-12-22', '2026-12-23']); // the 24th is a holiday
  const [first, second] = days.map((d) => d.times.map((t) => berlin(t).slice(11)));
  assert.equal(first[0], '12:30'); // 12:03 + 20 minutes, next quarter
  assert.equal(second[0], '11:30'); // the kitchen starts at 11:00
  assert.ok(first.includes('15:00') && !first.includes('15:15') && !first.includes('17:15') && first.includes('17:30'));
  assert.equal(first.at(-1), '22:00');
  const paused = pickupDays({ ...rules, pausedUntil: '2026-12-22T12:00:00Z' }, at('2026-12-22T11:03:00Z'));
  assert.equal(berlin(paused[0].times[0]).slice(11), '13:30');
  assert.deepEqual(pickupDays({ ...rules, orderAhead: 0 }, at('2026-12-22T11:03:00Z')), []);
  assert.deepEqual(pickupDays({ ...rules, acceptSchedule: null }, at('2026-12-22T11:03:00Z')), []);
});

test('pickupDays keeps wall-clock times when the clocks change', () => {
  const night = { ...rules, holidays: [], orderAhead: 1, preparationMinutes: 5, acceptSchedule: week(['01:00', '04:00']) };
  const times = (now: string) => pickupDays(night, at(now))[0].times.map((t) => berlin(t).slice(11));
  const spring = times('2027-03-27T23:30:00Z');
  assert.ok(spring.includes('01:45') && spring.includes('03:00') && !spring.some((t) => t.startsWith('02')));
  const autumn = times('2027-10-30T22:30:00Z');
  assert.ok(autumn.includes('01:15') && autumn.includes('04:00'));
});

test('redeemCoupon: any case, the better promotion, and what is missing', () => {
  const promo: Promotion = {
    id: 'a', name: 'Mittag', description: '', type: 'cart_percent', percent: 10, amount_cents: 0, min_order_cents: 1000,
    dishes: [], categories: [], orderMode: 'any', customer: 'any', oncePerCustomer: false, display: 'always',
    days: [], fromTime: '00:00', toTime: '23:59', startsOn: null, endsOn: null, coupon: 'MITTAG10',
  };
  const redeem = (promos: Promotion[], code: string, cents = 2000) =>
    redeemCoupon(promos, code, {
      day: 0, date: '2026-12-28', time: '12:00', orderMode: 'pickup',
      lines: [{ id: 'a', category: 'Suppen', quantity: 1, unitCents: cents, dishCents: cents }],
    });
  assert.deepEqual(redeem([promo], ' mittag10 '), { promo, discountCents: 200 });
  const better = { ...promo, id: 'b', percent: 20 };
  assert.deepEqual(redeem([promo, better], 'MITTAG10'), { promo: better, discountCents: 400 });
  assert.deepEqual(redeem([promo], 'MITTAG10', 900), { error: 'minimum', minOrderCents: 1000 });
  assert.deepEqual(redeem([{ ...promo, type: 'item_percent', categories: ['Tee'] }], 'MITTAG10'), { error: 'dishes' });
  for (const other of [{ ...promo, endsOn: '2026-12-27' }, { ...promo, coupon: '' }, { ...promo, display: 'limited' as const, days: [3] }])
    assert.deepEqual(redeem([other], 'MITTAG10'), { error: 'invalid' });
});

test('new settings are optional and checked', () => {
  const shop = { name: 'Phố', address: 'Teststr. 1', phone: '', preparation_minutes: 20 };
  const ok = (extra: object) => restaurantInput.safeParse({ ...shop, ...extra }).success;
  assert.ok(ok({}));
  assert.equal(restaurantInput.parse(shop).holidays, undefined); // absent, so the stored days stay
  assert.ok(ok({ holidays: [{ from: '2026-12-24', to: '2026-12-25' }], orderAhead: 7, autoAccept: true, accent: '#C0532E', logo: '' }));
  for (const bad of [
    { holidays: [{ from: '2026-12-25', to: '2026-12-24' }] },
    { holidays: [{ from: '2026-02-30', to: '2026-03-01' }] },
    { orderAhead: 15 },
    { accent: 'red' },
    { logo: 'https://example.org/logo.png' },
  ])
    assert.equal(ok(bad), false, JSON.stringify(bad));
  assert.ok(settingsPatch.safeParse({ pause: 'today' }).success);
  for (const bad of [{}, { pause: 1 }, { pause: 1441 }, { accepting: true, pause: 30 }, { accepting: 'yes' }])
    assert.equal(settingsPatch.safeParse(bad).success, false, JSON.stringify(bad));
  assert.equal(availabilityInput.parse({ id: 'a', available: false }).kind, 'item');
  const order = { key: 'c9bf9e57-1685-4c89-bafb-ff5af830be8a', name: 'An', phone: '0123456789', items: [{ id: 'a', quantity: 1 }] };
  assert.ok(orderInput.safeParse({ ...order, pickupAt: '2026-12-26T11:30:00.000Z', coupon: 'X' }).success);
  assert.equal(orderInput.safeParse({ ...order, pickupAt: 'soon' }).success, false);
});

test('a pickup time stays good for ten minutes, also across midnight', () => {
  const open = { ...rules, acceptSchedule: week(['00:00', '23:45']), orderAhead: 1 };
  const last = (now: Date) => at(pickupDays(open, now).at(-1)!.times.at(-1)!);
  const noon = at('2027-01-13T11:00:00Z');
  const first = at(pickupDays(open, noon)[0].times[0]);
  assert.equal(pickupOffered(open, first, at('2027-01-13T11:08:00Z')), true);
  assert.equal(pickupOffered(open, first, at('2027-01-13T11:30:00Z')), false);
  // 00:01 in Berlin: the new day has just begun, and every time it offers can be chosen.
  const night = at('2027-01-13T23:01:00Z');
  for (const day of pickupDays(open, night)) for (const time of day.times) assert.equal(pickupOffered(open, at(time), night), true, time);
  assert.equal(pickupOffered(open, last(noon), night), false, 'the day before is over');
});

test('phone numbers: digits decide, not the way they are typed', () => {
  const same = ['0170 1111111', '01701111111', '0170-1111111', '(0170) 111 11 11', '+49 170 1111111', '+49 (0)170 1111111', '0049 170 1111111'];
  assert.deepEqual([...new Set(same.map(phoneKey))], ['01701111111']);
  assert.notEqual(phoneKey('0170 1111112'), phoneKey(same[0]));
  const order = (phone: string) =>
    orderInput.safeParse({ key: '62f46340-b45a-49a2-9387-2f6af2dfd600', name: 'Gast', phone, items: [{ id: '1', quantity: 1 }] }).success;
  assert.deepEqual([...same, '07321 12', 'egal egal', '123456'].map(order), [...same.map(() => true), true, false, false]);
});
