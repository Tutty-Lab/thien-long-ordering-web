import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportQuery, summarize } from '../server/report-contract.js';
test('TL-F24 Berlin midnight, repeated hour, completed net vs gross items', () => {
  const q = reportQuery.parse({ from: '2026-10-25', to: '2026-10-25' });
  const orders = [
    '2026-10-24T21:59Z',
    '2026-10-24T22:00Z',
    '2026-10-25T00:30Z',
    '2026-10-25T01:30Z',
    '2026-10-25T23:00Z',
  ].map((created_at, i) => ({
    created_at,
    status: i === 2 ? 'CANCELLED' : 'DONE',
    total_cents: 900,
    items: [{ name: 'A', quantity: 2, unitCents: 500 }],
  }));
  const r = summarize(q, orders);
  assert.equal(r.orderCount, 3);
  assert.equal(r.byHour[2].orders, 2);
  assert.equal(r.revenueCents, 1800);
  assert.equal(r.topItems[0].revenueCents, 2000);
  assert.equal(r.avgOrderCents, 900);
  assert.equal(summarize({ ...q, granularity: 'week' }, orders).byPeriod[0].period, '2026-10-19');
  assert.equal(summarize({ ...q, granularity: 'month' }, []).completionRate, 0);
});
