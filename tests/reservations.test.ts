import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slots } from '../server/reservations.js';
import { settingsInput } from '../server/reservations-contract.js';
const settings = settingsInput.parse({
  reservations_enabled: true,
  max_party: 8,
  lead_minutes: 30,
  slot_minutes: 30,
  window_days: 365,
  capacity_per_slot: 5,
  schedule: Array(7).fill([['01:00', '04:00']]),
});
test('F19 Berlin gap, repeated hour, lead and capacity', () => {
  const times = (day: string) => slots(settings, day, new Map(), new Date('2026-01-01')).slots;
  assert.equal(times('2026-03-29').length, 4);
  assert.equal(times('2026-10-25').length, 8);
  assert.equal(times('2026-07-03')[0].at, '2026-07-02T23:00:00.000Z');
  assert.equal(times('2026-12-03')[0].at, '2026-12-03T00:00:00.000Z');
  const taken = new Map([[Date.parse('2026-12-03T00:30Z'), 5]]);
  assert.equal(slots(settings, '2026-12-03', taken, new Date('2026-12-03T00:00Z')).slots[0].time, '02:00');
  assert.throws(() => slots({ ...settings, reservations_enabled: false }, '2026-12-03', taken));
});
