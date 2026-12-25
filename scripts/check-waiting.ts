// What happens to an order nobody answers: the shop's phones ring, the operator is told, and in the end the guest is.
// The clock cannot be moved, so the orders are made older while the Worker is off. Run through `npm run test:worker`.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pushService } from './phones.js';
import { client, database, startWorker, type Options } from './worker-harness.js';

const folder = mkdtempSync(join(tmpdir(), 'thien-long-waiting-'));
const operator = randomUUID() + randomUUID();
const { phones, settled, internet } = pushService('tiem', 'dieu-hanh');
const bindings = { SESSION_SECRET: randomUUID() + randomUUID(), ADMIN_PASSWORD: randomUUID(), PROVISION_SECRET: operator };
const titles = (notices: Awaited<ReturnType<typeof settled>>) => notices.map((x) => [x.phone, x.title, x.body, x.page]);
let running = await startWorker(bindings, internet, { folder });
try {
  let { request, call, cookieOf } = client(running.root);
  const boss = cookieOf((await request('super-login', { body: { secret: operator } })).headers);
  const open = async (slug: string, name: string, settings: object = {}) => {
    const { adminPassword } = await call('provision-tenant', { cookie: boss, body: { slug, name }, expected: 201 });
    await call('seed-menu', { cookie: boss, body: { target: slug } });
    const cookie = cookieOf((await request('login&tenant=' + slug, { body: { username: 'admin', password: adminPassword } })).headers);
    const shop = (action: string, options: Options = {}) => call(action + '&tenant=' + slug, { cookie, ...options });
    const { preparation_minutes } = await shop('admin-settings');
    const save = (extra: object = {}) =>
      shop('admin-settings', { method: 'PUT', body: { name, address: 'Hauptstraße 1', phone: '07321 1', preparation_minutes, accepting: true, ...settings, ...extra } });
    await save();
    const [dish] = (await shop('menu')).filter((x: { optionGroups: unknown[] }) => !x.optionGroups.length);
    const order = async () =>
      (await shop('orders', { body: { key: randomUUID(), name: 'Khách', phone: '0123456789', items: [{ id: dish.id, quantity: 1 }] }, expected: 201 })).id as string;
    return { shop, save, order };
  };
  const busy = await open('dang-cho', 'Phở Đang Chờ');
  const asleep = await open('ngu-quen', 'Quán Ngủ Quên');
  const patient = await open('cu-cho', 'Quán Cứ Chờ', { answerMinutes: 0 });
  assert.deepEqual([(await busy.shop('admin-settings')).answerMinutes, (await patient.shop('admin-settings')).answerMinutes], [15, 0]);

  // --- Whose phones ---
  const device = (name: string) => ({ ...phones.get(name)!.device, hello: true });
  await busy.shop('admin-push', { body: device('tiem'), expected: 201 });
  await call('super-push', { expected: 401 });
  await busy.shop('super-push', { body: device('tiem'), expected: 401 });
  await call('super-push', { cookie: boss, body: device('dieu-hanh'), expected: 201 });
  assert.match((await call('super-push', { cookie: boss })).key, /^[\w-]{87}$/);
  assert.deepEqual((await settled(2)).map((x) => [x.phone, x.title]), [['dieu-hanh', 'Đã bật cảnh báo'], ['tiem', 'Đã bật báo đơn']]);

  // --- New orders: only the shop hears about them ---
  const [waiting, missed, kept] = [await busy.order(), await asleep.order(), await patient.order()];
  assert.deepEqual((await settled(1)).map((x) => x.phone), ['tiem']);
  assert.deepEqual(await call('super-waiting', { cookie: boss }), []);
  await call('super-waiting', { expected: 401 });

  // --- After 6 minutes, 16 minutes and two hours ---
  await running.dispose();
  await database(folder, async (sql) => {
    for (const [id, minutes] of [[waiting, 6], [missed, 16], [kept, 120]])
      await sql(`UPDATE orders SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-${minutes} minutes') WHERE id='${id}'`);
  });
  running = await startWorker(bindings, internet, { folder });
  ({ request, call, cookieOf } = client(running.root));
  await busy.save(); // anything that changes the times sets the clock again
  const price = (await busy.shop('admin-orders'))[0].total_cents / 100;
  assert.ok(price > 0);
  assert.deepEqual(titles(await settled(4)), [
    ['dieu-hanh', 'Quán Ngủ Quên: lỡ 1 đơn', 'Khách đã chờ 16 phút. Gọi 07321 1.', 'superadmin'],
    ['dieu-hanh', 'Quán Cứ Chờ: 1 đơn chưa ai nhận', 'Khách đã chờ 120 phút. Gọi 07321 1.', 'superadmin'],
    ['dieu-hanh', 'Phở Đang Chờ: 1 đơn chưa ai nhận', 'Khách đã chờ 6 phút. Gọi 07321 1.', 'superadmin'],
    ['tiem', '1 đơn đang chờ bạn nhận', 'Khách đã chờ 6 phút. Chạm để nhận đơn.', 'orders'],
  ]);

  const guest = async (shop: typeof busy.shop, id: string) => {
    const { status, cancelReason } = await shop('order&id=' + id, { cookie: undefined });
    return [status, cancelReason];
  };
  assert.deepEqual(await guest(busy.shop, waiting), ['NEW', '']);
  assert.deepEqual(await guest(asleep.shop, missed), ['CANCELLED', 'no-answer']);
  assert.deepEqual(await guest(patient.shop, kept), ['NEW', ''], 'this shop lets the guest wait');

  // --- What the operator sees ---
  const calls: { name: string; phone: string; orders: number }[] = await call('super-waiting', { cookie: boss });
  assert.deepEqual(calls.map((x) => [x.name, x.phone, x.orders]).sort(), [['Phở Đang Chờ', '07321 1', 1], ['Quán Cứ Chờ', '07321 1', 1]]);
  const shops: { slug: string; missed_30d: number; setup: { alerts: boolean } }[] = await call('tenants', { cookie: boss });
  const facts = (slug: string) => { const shop = shops.find((x) => x.slug === slug)!; return [shop.missed_30d, shop.setup.alerts]; };
  assert.deepEqual([facts('dang-cho'), facts('ngu-quen')], [[0, true], [1, false]]);

  // --- Answered: the operator's list is short again, and nobody is told twice ---
  await busy.shop('admin-orders', { method: 'PATCH', body: { id: waiting, status: 'PREPARING' } });
  assert.deepEqual((await call('super-waiting', { cookie: boss })).map((x: { name: string }) => x.name), ['Quán Cứ Chờ']);
  assert.deepEqual(await settled(1).then(titles), []);
  // The guest still wants the food after the shop has called back.
  await asleep.shop('admin-orders', { method: 'PATCH', body: { id: missed, from: 'CANCELLED', status: 'PREPARING', minutes: 20 } });
  assert.deepEqual(await guest(asleep.shop, missed), ['PREPARING', '']);
  await call('super-push', { cookie: boss, method: 'DELETE', body: { endpoint: phones.get('dieu-hanh')!.device.endpoint } });
  console.log(JSON.stringify({ check: 'waiting', pass: true }));
} finally {
  await running.dispose();
  rmSync(folder, { recursive: true, force: true });
}
