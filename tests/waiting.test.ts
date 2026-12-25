import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deadlines } from '../server/waiting.js';

const MINUTE = 60_000;
const lunch: [string, string][] = [['11:00', '14:00']];
const shop = {
  accepting: true, acceptSchedule: Array.from({ length: 7 }, () => lunch), pausedUntil: null, holidays: [],
  preparationMinutes: 20, orderAhead: 7, answerMinutes: 15,
};
const berlin = (time: string) => new Date(`2026-12-28T${time}:00+01:00`); // a Monday
const clock = (at: number) => new Date(at).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
const minutesOfRinging = (order: ReturnType<typeof deadlines>, from: Date, to: Date) => {
  const heard: string[] = [];
  for (let now = +from; now < +to; now += MINUTE) if (order.ringing(now)) heard.push(clock(now));
  return [heard[0], heard.at(-1), heard.length];
};

test('an order for right now rings for a quarter of an hour, then the guest is told', () => {
  const order = deadlines(shop, berlin('12:00'), null);
  assert.deepEqual(minutesOfRinging(order, berlin('11:00'), berlin('14:00')), ['12:00', '12:14', 15]);
  assert.deepEqual([clock(order.escalate), clock(order.end)], ['12:05', '12:15']);
  assert.equal(clock(order.next(+berlin('12:03'))), '12:04');
  assert.equal(order.next(+berlin('13:00')), +berlin('13:00'), 'overdue: at once');
});

test('an order for later waits until the kitchen would have to start, and rings again just before', () => {
  const order = deadlines(shop, berlin('11:10'), berlin('13:30'));
  assert.deepEqual([clock(order.escalate), clock(order.end)], ['13:00', '13:10']);
  assert.equal(order.ringing(+berlin('11:20')), true);
  assert.equal(order.ringing(+berlin('12:00')), false);
  assert.equal(clock(order.next(+berlin('12:00'))), '12:55');
  assert.equal(order.ringing(+berlin('13:09')), true);
  assert.equal(order.ringing(+berlin('13:10')), false);
});

test('an order placed at night rings when the shop opens', () => {
  const order = deadlines(shop, new Date('2026-12-28T02:00:00+01:00'), berlin('11:30'));
  assert.equal(order.ringing(+berlin('02:01')), false);
  assert.equal(clock(order.next(+berlin('02:01'))), '10:55'); // the kitchen starts at 11:10
  assert.equal(order.ringing(+berlin('11:00')), true);
  assert.deepEqual([clock(order.escalate), clock(order.end)], ['11:05', '11:15']);
});

test('a shop may let its guests wait', () => {
  const order = deadlines({ ...shop, answerMinutes: 0 }, berlin('12:00'), null);
  assert.equal(order.end, Infinity);
  assert.equal(order.next(+berlin('13:00')), Infinity);
});
