// End-to-end check of taking orders: opening rules, pickup times, sold-out dishes, choices, coupons,
// accepting and refusing, the kitchen's own access, the order of the menu and the notices to the owner's
// phone. Runs the built Worker on a throwaway database. Run through `npm run test:worker`.
import { createDecipheriv, createECDH, createHmac, randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { Response } from 'miniflare';
import { startWorker } from './worker-harness.js';

// A phone as its browser sets it up, and the browsers' push services: every message is opened with the phone's key.
function phone(name: string) {
  const keys = createECDH('prime256v1');
  keys.generateKeys();
  const auth = randomBytes(16);
  const hmac = (key: Buffer, ...parts: Buffer[]) => createHmac('sha256', key).update(Buffer.concat(parts)).digest();
  const expand = (salt: Buffer, secret: Buffer, info: Buffer, length: number) => hmac(hmac(salt, secret), info, Buffer.of(1)).subarray(0, length);
  return {
    device: { endpoint: 'https://web.push.apple.com/' + name, p256dh: keys.getPublicKey('base64url'), auth: auth.toString('base64url') },
    open(message: Buffer) {
      const [salt, sender, sealed] = [message.subarray(0, 16), message.subarray(21, 86), message.subarray(86)];
      const secret = expand(auth, keys.computeSecret(sender), Buffer.concat([Buffer.from('WebPush: info\0'), keys.getPublicKey(), sender]), 32);
      const cipher = createDecipheriv('aes-128-gcm', expand(salt, secret, Buffer.from('Content-Encoding: aes128gcm\0'), 16), expand(salt, secret, Buffer.from('Content-Encoding: nonce\0'), 12));
      cipher.setAuthTag(sealed.subarray(-16));
      const text = Buffer.concat([cipher.update(sealed.subarray(0, -16)), cipher.final()]);
      assert.equal(text.at(-1), 2);
      return JSON.parse(text.subarray(0, -1).toString());
    },
  };
}
const phones = new Map(['chu-tiem', 'may-cu', 'tiem-hai'].map((name) => [name, phone(name)]));
const notices: { phone: string; title: string; body: string; page: string }[] = [];
let gone = '';

const operator = randomUUID() + randomUUID();
const { root, dispose } = await startWorker({
  SESSION_SECRET: randomUUID() + randomUUID(),
  ADMIN_PASSWORD: randomUUID(),
  PROVISION_SECRET: operator,
}, async (request) => {
  const name = new URL(request.url).pathname.slice(1);
  assert.match(request.headers.get('authorization') ?? '', /^vapid t=[\w.-]+, k=[\w-]{87}$/);
  assert.equal(request.headers.get('content-encoding'), 'aes128gcm');
  if (name === gone) return new Response(null, { status: 410 });
  notices.push({ phone: name, ...phones.get(name)!.open(Buffer.from(await request.arrayBuffer())) });
  return new Response(null, { status: 201 });
});

type Options = { method?: string; body?: unknown; cookie?: string; expected?: number; etag?: string; ip?: string };
async function request(action: string, { method, body, cookie, expected = 200, etag, ip }: Options = {}) {
  const verb = method ?? (body === undefined ? 'GET' : 'POST');
  const res = await fetch(root + action, {
    method: verb,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
      ...(etag ? { 'If-None-Match': etag } : {}),
      ...(ip ? { 'CF-Connecting-IP': ip } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  assert.equal(res.status, expected, `${verb} ${action} got ${res.status} ${data?.error ?? ''} ${data?.reason ?? ''}`);
  return { data, headers: res.headers };
}
const call = async (action: string, options?: Options) => (await request(action, options)).data;
const cookieOf = (headers: Headers) => headers.get('set-cookie')!.split(';')[0];

const DAY = 86_400_000;
const berlinDay = (at: number) => new Date(at).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const today = berlinDay(Date.now());
const tomorrow = new Date(Date.parse(today) + DAY).toISOString().slice(0, 10);

try {
  const boss = cookieOf((await request('super-login', { body: { secret: operator } })).headers);
  const open = async (slug: string) => {
    const { adminPassword } = await call('provision-tenant', { cookie: boss, body: { slug, name: slug }, expected: 201 });
    await call('seed-menu', { cookie: boss, body: { target: slug } });
    return cookieOf((await request('login&tenant=' + slug, { body: { username: 'admin', password: adminPassword } })).headers);
  };
  const owner = await open('bep-mot');
  const other = await open('bep-hai');
  const shop = (action: string, options: Options = {}) => call(action + '&tenant=bep-mot', options);
  const admin = (action: string, options: Options = {}) => shop(action, { cookie: owner, ...options });
  const state = () => shop('restaurant');

  type Group = { id: string; minSelect: number; maxSelect: number; options: { id: string; soldOut?: boolean }[] };
  type Dish = { id: string; name: string; price: number; soldOut?: boolean; optionGroups: Group[] };
  const menu: Dish[] = await shop('menu');
  const plain = menu.find((x) => !x.optionGroups.length && x.price >= 5)!;
  const choice = menu.find((x) => x.optionGroups.some((g) => g.minSelect === 1 && g.options.length >= 2))!;
  const guest = (extra: object = {}) => ({
    key: randomUUID(),
    name: 'Khách',
    phone: '0123456789',
    items: [{ id: plain.id, quantity: 2 }],
    ...extra,
  });
  // Every guest orders from an address of their own; the limits per address are checked at the end.
  let guests = 0;
  const order = (extra: object = {}, expected = 201) =>
    shop('orders', { body: guest(extra), expected, ip: '192.0.2.' + ++guests });

  // --- Switched off, open, paused, on holiday ---
  assert.deepEqual([(await state()).closedReason, (await state()).acceptingNow], ['off', false]);
  assert.equal((await order({}, 409)).reason, 'off');
  const always = Array(7).fill([['00:00', '23:59']]);
  const seated = { mode: 'table', tableNumber: '7', phone: undefined, name: undefined };
  assert.deepEqual([(await state()).tableOrders, (await state()).language], [false, 'de']);
  assert.equal((await order(seated, 409)).reason, 'table-off', 'a new shop starts without orders from the table');
  const base = { ...(await admin('admin-settings')), address: 'Teststr. 1', phone: '07321 1', accepting: true, tableOrders: true };
  const save = (extra: object = {}) => admin('admin-settings', { method: 'PUT', body: { ...base, ...extra } });
  await save();
  assert.deepEqual(
    [(await state()).acceptingNow, (await state()).closedReason, (await state()).slug, (await state()).orderAhead],
    [true, null, 'bep-mot', 0],
  );
  const paused = await admin('admin-settings', { method: 'PATCH', body: { pause: 30, message: 'Bếp đang đông' } });
  assert.deepEqual([paused.acceptingNow, paused.closedReason, paused.closedMessage], [false, 'paused', 'Bếp đang đông']);
  assert.ok(Math.abs(Date.parse(paused.opensAt) - Date.now() - 30 * 60_000) < 60_000);
  assert.equal((await order({}, 409)).reason, 'paused');
  await save(); // saving the settings form must not end a pause
  assert.equal((await state()).closedReason, 'paused');
  await admin('admin-settings', { method: 'PATCH', body: { pause: 'resume' } });
  assert.equal((await state()).acceptingNow, true);
  await admin('admin-settings', { method: 'PATCH', body: { pause: 'today' } });
  assert.equal(berlinDay(Date.parse((await state()).opensAt)), tomorrow);
  await admin('admin-settings', { method: 'PATCH', body: { pause: 'resume' } });
  await admin('admin-settings', { method: 'PATCH', body: { pause: 3 }, expected: 400 });
  await admin('admin-settings', { method: 'PATCH', body: { accepting: false } });
  assert.equal((await state()).closedReason, 'off');
  await admin('admin-settings', { method: 'PATCH', body: { accepting: true } });
  await shop('admin-settings', { method: 'PATCH', body: { accepting: false }, cookie: other, expected: 401 });
  await save({ holidays: [{ from: today, to: today }] });
  assert.equal((await state()).closedReason, 'holiday');
  assert.equal(berlinDay(Date.parse((await state()).opensAt)), tomorrow);
  assert.equal((await order({}, 409)).reason, 'holiday');
  await save({ holidays: [{ from: tomorrow, to: today }] }).then(
    () => assert.fail('a holiday that ends before it starts'),
    (error) => assert.match(String(error), /got 400/),
  );

  // --- Pickup at a chosen time, also while closed today ---
  assert.deepEqual((await shop('pickup-times')).days, [], 'nothing to choose before the owner allows it');
  await save({ holidays: [{ from: today, to: today }], orderAhead: 3, acceptSchedule: always });
  const { days } = await shop('pickup-times');
  assert.deepEqual(days.map((d: { date: string }) => d.date)[0], tomorrow);
  assert.equal(days.length, 2);
  const later: string = days[0].times[4];
  const planned = await order({ pickupAt: later });
  assert.equal((await order({ pickupAt: new Date(Date.parse(later) + 60_000).toISOString() }, 409)).reason, 'pickup-time');
  assert.equal((await order({ pickupAt: new Date(Date.now() + 9 * DAY).toISOString() }, 409)).reason, 'pickup-time');
  const atTable = { mode: 'table', tableNumber: '3', pickupAt: later, phone: undefined, name: undefined };
  assert.equal((await order(atTable, 409)).reason, 'holiday', 'a table order is always for now');
  await save({ holidays: [], orderAhead: 3, acceptSchedule: always });
  const asap = await order();
  assert.deepEqual([planned.number, asap.number, asap.status, asap.dueAt], [1, 2, 'NEW', null]);

  // --- Choices and sold-out dishes ---
  const group = choice.optionGroups.find((g) => g.minSelect === 1)!;
  const picked = choice.optionGroups.flatMap((g) => g.options.slice(0, g.minSelect).map((o) => o.id));
  const line = { id: choice.id, quantity: 1, options: picked };
  assert.equal((await order({ items: [{ id: choice.id, quantity: 1 }] }, 400)).reason, 'options');
  await order({ items: [{ ...line, note: 'Không cay' }] });
  const soldOut = async () => (await shop('menu') as Dish[]).filter((x) => x.soldOut).map((x) => x.id);
  const stock = (body: object, expected = 200) => admin('admin-menu', { method: 'PATCH', body, expected });
  await stock({ id: plain.id, available: false });
  assert.deepEqual(await soldOut(), [plain.id], 'a sold-out dish stays on the menu, marked');
  assert.deepEqual([(await order({}, 400)).reason, (await order({}, 400)).item], ['item-unavailable', plain.id]);
  await stock({ id: plain.id, available: false, until: today }, 400);
  await stock({ id: plain.id, available: false, until: tomorrow });
  assert.deepEqual(await soldOut(), [plain.id]);
  await order({ pickupAt: later }); // back in stock by then
  await stock({ id: plain.id, available: true });
  assert.deepEqual(await soldOut(), []);
  await stock({ kind: 'option', id: picked[0], available: false });
  assert.equal((await order({ items: [line] }, 400)).reason, 'options');
  const groups = await admin('admin-option-groups');
  const stored = groups.find((g: Group) => g.id === group.id);
  await admin('admin-option-groups', { method: 'PUT', body: stored });
  const again = (await shop('menu') as Dish[]).find((x) => x.id === choice.id)!;
  assert.equal(again.optionGroups.flatMap((g) => g.options).find((o) => o.id === picked[0])!.soldOut, true, 'editing a group keeps what is sold out');
  for (const o of group.options) await stock({ kind: 'option', id: o.id, available: false });
  assert.ok((await soldOut()).includes(choice.id), 'no choice left for a mandatory group');
  for (const o of group.options) await stock({ kind: 'option', id: o.id, available: true });
  await call('admin-menu&tenant=bep-hai', { cookie: other, method: 'PATCH', body: { kind: 'option', id: picked[0], available: false }, expected: 404 });
  const dish = (await admin('admin-menu')).find((x: Dish) => x.id === plain.id);
  await admin('admin-menu', { method: 'PUT', body: { ...dish, hidden: true } });
  assert.ok(!(await shop('menu') as Dish[]).some((x) => x.id === plain.id), 'a hidden dish is off the menu');
  assert.equal((await order({}, 400)).reason, 'item-unavailable');
  await admin('admin-menu', { method: 'PUT', body: { ...dish, hidden: false } });

  // --- Allergens and additives: nothing is ever guessed, and "not stated" stays apart from "none" ---
  const stated = async (id: string) => (await shop('menu')).find((x: Dish) => x.id === id) as { allergens?: string[]; marks?: string[] };
  const declare = (ids: string[], allergens: string[] | null, expected = 200) => admin('admin-allergens', { method: 'PUT', body: { ids, allergens }, expected });
  const everything = (await shop('menu') as Dish[]).map((x) => x.id);
  assert.ok((await shop('menu')).every((x: object) => !('allergens' in x) && !('marks' in x)), 'a new menu states nothing');
  await declare(everything, ['wheat', 'soy']);
  assert.ok((await shop('menu')).every((x: { allergens?: string[] }) => x.allergens?.join() === 'wheat,soy'), 'all dishes in one go');
  await declare([plain.id], []);
  assert.deepEqual([(await stated(plain.id)).allergens, (await stated(choice.id)).allergens], [[], ['wheat', 'soy']]);
  const marked = (await admin('admin-menu')).find((x: Dish) => x.id === plain.id);
  await admin('admin-menu', { method: 'PUT', body: { ...marked, allergens: ['fish', 'enhancer'], marks: ['halal'] } });
  const { allergens: _, marks: __, ...older } = marked;
  await admin('admin-menu', { method: 'PUT', body: older });
  assert.deepEqual(await stated(plain.id).then((x) => [x.allergens, x.marks]), [['fish', 'enhancer'], ['halal']], 'a page of an older version keeps both');
  await declare([plain.id, 'nowhere'], ['milk'], 404);
  await call('admin-allergens&tenant=bep-hai', { cookie: other, method: 'PUT', body: { ids: [plain.id], allergens: ['milk'] }, expected: 404 });
  await declare([plain.id], ['sugar'], 400);
  await shop('admin-allergens', { method: 'PUT', body: { ids: [plain.id], allergens: [] }, expected: 401 });
  assert.deepEqual((await stated(plain.id)).allergens, ['fish', 'enhancer'], 'a refused request changes nothing');
  await declare(everything, null);
  assert.equal((await stated(plain.id)).allergens, undefined);

  // --- Coupons ---
  const promo = {
    id: 'lunch', name: 'Mittag', description: '', type: 'cart_percent', percent: 10, amount_cents: 0, min_order_cents: 1000,
    orderMode: 'any', customer: 'any', oncePerCustomer: false, exclusive: false, display: 'coupon_only',
    days: [], fromTime: '00:00', toTime: '23:59', coupon: 'MITTAG10', active: true,
  };
  await admin('admin-promotions', { body: promo, expected: 201 });
  const tryCoupon = (code: string, subtotalCents: number, expected = 200) =>
    shop('coupon', { body: { code, subtotalCents }, expected });
  assert.equal((await tryCoupon('mittag10', 2000)).discountCents, 200);
  assert.deepEqual([(await tryCoupon('mittag10', 900, 400)).reason, (await tryCoupon('nope', 2000, 400)).reason], ['coupon-minimum', 'coupon-invalid']);
  assert.equal((await tryCoupon('mittag10', 900, 400)).minOrderCents, 1000);
  assert.equal((await order({ coupon: 'nope' }, 400)).reason, 'coupon-invalid');
  const cheap = await order({ coupon: 'mittag10' });
  assert.equal(Math.round(cheap.discount * 100), Math.round(plain.price * 2 * 10));
  // Once per guest: the number counts however it is typed, and the page does not promise what the order may not get.
  const once = { ...promo, id: 'once', percent: 50, min_order_cents: 0, oncePerCustomer: true, display: 'always', coupon: '' };
  await admin('admin-promotions', { body: once, expected: 201 });
  assert.ok(!(await shop('promotions')).some((x: { id: string }) => x.id === 'once'));
  const discounts = [];
  for (const phone of ['0170 1111111', '+49 170 111-1111', '0170 1111112']) discounts.push((await order({ phone })).discount);
  assert.deepEqual(discounts.map((x) => x > 0), [true, false, true]);
  await admin('admin-promotions', { method: 'PATCH', body: { id: 'once', active: false } });

  // --- The owner accepts, changes the time, refuses ---
  type Order = Record<string, any>;
  const orders = async (): Promise<Order[]> => admin('admin-orders');
  const find = async (id: string) => (await orders()).find((x) => x.id === id)!;
  const move = (body: object, expected = 200) => admin('admin-orders', { method: 'PATCH', body, expected });
  const key = (await admin('admin-kitchen', { method: 'POST', body: {} })).key as string;
  const cook = cookieOf((await request('kitchen-login&tenant=bep-mot', { body: { key } })).headers);
  const tickets = async (): Promise<Order[]> => shop('kitchen-orders', { cookie: cook });
  assert.deepEqual(await tickets(), [], 'the kitchen sees nothing the owner has not accepted');
  await move({ id: asap.id, status: 'PREPARING', from: 'NEW', minutes: 25 });
  const accepted = await find(asap.id);
  assert.ok(Math.abs(Date.parse(accepted.due_at) - Date.now() - 25 * 60_000) < 60_000);
  assert.equal((await move({ id: asap.id, status: 'CANCELLED', from: 'NEW' }, 409)).reason, 'stale');
  await move({ id: asap.id, minutes: 40 });
  const seen = await shop('order&id=' + asap.id);
  assert.deepEqual([seen.status, seen.number], ['PREPARING', 2]);
  assert.ok(Math.abs(Date.parse(seen.dueAt) - Date.now() - 40 * 60_000) < 60_000, 'the guest sees the new time');
  await move({ id: planned.id, status: 'PREPARING', from: 'NEW' });
  assert.equal((await find(planned.id)).due_at, later, 'an order for later keeps its time');
  await move({ id: cheap.id, status: 'CANCELLED', from: 'NEW', reason: 'Bếp hết bánh' });
  const refused = await shop('order&id=' + cheap.id);
  assert.deepEqual([refused.status, refused.cancelReason], ['CANCELLED', 'Bếp hết bánh']);
  await move({ status: 'DONE' }, 400);
  await move({ id: randomUUID(), status: 'DONE' }, 404);

  // --- The kitchen: tickets without prices or phone numbers, and only "ready" ---
  const [first, second] = await tickets();
  assert.deepEqual([first.id, second.id], [asap.id, planned.id], 'the next one due comes first');
  assert.deepEqual(first.items, [{ name: plain.name, quantity: 2, options: [], note: '' }]);
  assert.doesNotMatch(JSON.stringify(await tickets()), /phone|cents|0123456789|address/i);
  const poll = await request('kitchen-orders&tenant=bep-mot', { cookie: cook });
  await request('kitchen-orders&tenant=bep-mot', { cookie: cook, etag: poll.headers.get('etag')!, expected: 304 });
  const ready = (body: object, expected = 200, cookie = cook) =>
    shop('kitchen-orders', { cookie, method: 'PATCH', body, expected });
  await ready({ id: asap.id, status: 'READY' });
  assert.equal((await ready({ id: asap.id, status: 'READY' }, 409)).reason, 'stale');
  assert.equal((await shop('order&id=' + asap.id)).status, 'READY');
  await ready({ id: asap.id, status: 'PREPARING' });
  for (const status of ['CANCELLED', 'DONE', 'NEW']) await ready({ id: asap.id, status }, 400);
  await ready({ id: cheap.id, status: 'READY' }, 409);
  await shop('kitchen-orders', { expected: 401 });
  for (const action of ['admin-orders', 'admin-settings', 'admin-report', 'admin-kitchen'])
    await shop(action, { cookie: cook, expected: 401 });
  assert.equal((await admin('kitchen-orders')).length, 2, 'the owner may look into the kitchen');
  await call('kitchen-orders&tenant=bep-hai', { cookie: owner, expected: 401 });
  await call('kitchen-orders&tenant=bep-hai', { cookie: cook.replace('bep-mot', 'bep-hai'), expected: 401 });
  await call('kitchen-login&tenant=bep-hai', { body: { key }, expected: 401 });

  // --- A new link locks the old phones out ---
  const fresh = (await admin('admin-kitchen', { method: 'POST', body: {} })).key;
  assert.notEqual(fresh, key);
  await shop('kitchen-orders', { cookie: cook, expected: 401 });
  assert.equal((await shop('kitchen-session', { cookie: cook })).authenticated, false);
  await shop('kitchen-login', { body: { key: fresh } });
  await admin('admin-kitchen', { method: 'DELETE' });
  await shop('kitchen-login', { body: { key: fresh }, expected: 401 });

  // --- Accepting by itself ---
  await save({ autoAccept: true });
  const auto = await order();
  assert.equal(auto.status, 'PREPARING');
  assert.ok(Math.abs(Date.parse(auto.dueAt) - Date.now() - 20 * 60_000) < 60_000);
  assert.equal((await call('admin-orders&tenant=bep-hai', { cookie: other })).length, 0);

  // --- The menu in the order the owner wants ---
  type Category = { name: string };
  const names = (await admin('admin-categories') as Category[]).map((x) => x.name);
  const arrange = (body: object, expected = 200, cookie = owner) => admin('admin-menu-order', { method: 'PUT', body, expected, cookie });
  const shown = async () => [...new Set((await shop('menu') as (Dish & { category: string })[]).map((x) => x.category))];
  assert.deepEqual(await shown(), names, 'a copied menu keeps its order');
  await arrange({ categories: [...names].reverse() });
  assert.deepEqual(await shown(), [...names].reverse());
  assert.deepEqual((await admin('admin-categories') as Category[]).map((x) => x.name), [...names].reverse());
  const dishesOf = async (category: string) => (await shop('menu') as (Dish & { category: string })[]).filter((x) => x.category === category).map((x) => x.id);
  const first3 = await dishesOf(names[0]);
  await arrange({ category: names[0], items: [...first3].reverse() });
  assert.deepEqual(await dishesOf(names[0]), [...first3].reverse());
  for (const body of [{ categories: names.slice(1) }, { categories: [...names, 'Lạ'] }, { categories: names.map(() => names[0]) }, { category: names[1], items: first3 }])
    await arrange(body, 409);
  await arrange({ categories: [] }, 400);
  await arrange({ categories: names }, 401, other);
  const stored2 = (await admin('admin-menu') as Record<string, any>[]).find((x) => x.id === first3[0])!;
  await admin('admin-menu', { method: 'PUT', body: { ...stored2, category: names[1] } });
  assert.equal((await dishesOf(names[1])).at(-1), first3[0], 'a dish moved to another category goes to its end');
  await admin('admin-menu', { method: 'PUT', body: { ...stored2, name: 'Neu', category: names[1] } });
  await admin('admin-categories', { body: { name: 'Mới' }, expected: 201 });
  assert.equal((await admin('admin-categories') as Category[]).at(-1)!.name, 'Mới');

  // --- Removing dishes, renaming and removing categories ---
  await admin('admin-categories', { method: 'PUT', body: { name: 'Mới', newName: names[0] }, expected: 409 });
  await admin('admin-categories', { method: 'PUT', body: { name: 'Không có', newName: 'Khác' }, expected: 404 });
  await admin('admin-categories', { method: 'PUT', body: { name: 'Mới', newName: 'Tất cả' }, expected: 400 });
  await admin('admin-categories', { method: 'DELETE', body: { name: names[0] }, expected: 409 });
  await admin('admin-categories', { method: 'DELETE', body: { name: 'Mới' } });
  await admin('admin-categories', { method: 'DELETE', body: { name: 'Mới' }, expected: 404 });
  const before = await dishesOf(names[1]);
  const listed = (await admin('admin-categories') as Category[]).map((x) => x.name);
  await admin('admin-categories', { method: 'PUT', body: { name: names[1], newName: 'Umbenannt' } });
  assert.deepEqual(await dishesOf('Umbenannt'), before, 'the dishes move along with their category');
  assert.deepEqual((await admin('admin-categories') as Category[]).map((x) => x.name), listed.map((name) => (name === names[1] ? 'Umbenannt' : name)), 'a renamed category keeps its place');
  await admin('admin-menu', { method: 'DELETE', body: { id: first3[0] }, expected: 401, cookie: other });
  await admin('admin-menu', { method: 'DELETE', body: { id: first3[0] } });
  await admin('admin-menu', { method: 'DELETE', body: { id: first3[0] }, expected: 404 });
  assert.deepEqual(await dishesOf('Umbenannt'), before.filter((id) => id !== first3[0]));
  await admin('admin-categories', { method: 'PUT', body: { name: 'Umbenannt', newName: names[1] } });

  // --- Orders from the table and the language of the ordering page ---
  await save({ autoAccept: false, tableOrders: false, language: 'vi' });
  assert.deepEqual([(await state()).tableOrders, (await state()).language], [false, 'vi']);
  assert.equal((await order(seated, 409)).reason, 'table-off');
  assert.equal((await admin('admin-settings', { method: 'PATCH', body: { tableOrders: true } })).tableOrders, true);
  assert.deepEqual([(await state()).tableOrders, (await state()).language, (await state()).acceptingNow], [true, 'vi', true], 'one tap changes nothing else');
  await admin('admin-settings', { method: 'PATCH', body: { tableOrders: false } });
  await save({ autoAccept: false, tableOrders: undefined, language: undefined });
  assert.deepEqual([(await state()).tableOrders, (await state()).language], [false, 'vi'], 'an older page keeps both');
  await save({ autoAccept: false });

  // --- The owner's phone hears about orders and bookings, also when the page is closed ---
  const settled = async (count: number) => {
    for (let i = 0; i < 100 && notices.length < count; i++) await new Promise((done) => setTimeout(done, 50));
    await new Promise((done) => setTimeout(done, 100));
    return notices.splice(0).sort((a, b) => a.phone.localeCompare(b.phone));
  };
  const enrol = (name: string, extra: object = {}, expected = 201) => admin('admin-push', { body: { ...phones.get(name)!.device, ...extra }, expected });
  assert.match((await admin('admin-push')).key, /^[\w-]{87}$/);
  await shop('admin-push', { expected: 401 });
  await shop('admin-push', { cookie: other, body: phones.get('chu-tiem')!.device, expected: 401 });
  await enrol('chu-tiem', { endpoint: 'https://example.com/x' }, 400);
  await enrol('chu-tiem', { hello: true });
  assert.deepEqual((await settled(1)).map((x) => [x.phone, x.title]), [['chu-tiem', 'Đã bật báo đơn']]);
  await enrol('may-cu');
  await call('admin-push&tenant=bep-hai', { cookie: other, body: phones.get('tiem-hai')!.device, expected: 201 });
  await order(seated);
  const rung = await settled(2);
  assert.deepEqual(rung.map((x) => [x.phone, x.page]), [['chu-tiem', 'orders'], ['may-cu', 'orders']], 'only this shop’s phones');
  assert.match(rung[0].title, /^Đơn mới #\d+ · \d+,\d\d\s€$/);
  assert.equal(rung[0].body, 'Bàn 7 · Chạm để nhận đơn.');
  gone = 'may-cu';
  await order();
  assert.deepEqual((await settled(1)).map((x) => x.phone), ['chu-tiem']);
  gone = '';
  await order();
  assert.deepEqual((await settled(1)).map((x) => x.phone), ['chu-tiem'], 'a phone whose browser gave up is forgotten');
  await save({ autoAccept: true });
  await order();
  assert.match((await settled(1))[0].title, /^Đơn #\d+ đã vào bếp/);
  await admin('admin-push', { method: 'DELETE', body: { endpoint: phones.get('chu-tiem')!.device.endpoint } });
  await order();
  assert.deepEqual(await settled(1).then((x) => x.length), 0);

  // --- What a phone puts on its home screen ---
  const app = async (name: string) => shop('manifest&app=' + name);
  assert.deepEqual([(await app('admin')).start_url, (await app('kitchen')).start_url, (await app('order')).start_url], ['/admin?tenant=bep-mot', '/bep?tenant=bep-mot', '/?tenant=bep-mot']);
  assert.equal((await call('manifest&app=admin')).start_url, '/admin');

  // --- One address: ten pickup orders in five minutes, but a whole dining room of table orders ---
  const from = (ip: string, extra: object, expected: number) => shop('orders', { body: guest(extra), expected, ip });
  for (let i = 0; i < 10; i++) await from('198.51.100.1', {}, 201);
  await from('198.51.100.1', {}, 429);
  const table = { mode: 'table', name: undefined, phone: undefined };
  for (let i = 1; i <= 15; i++) await from('198.51.100.1', { ...table, tableNumber: String(i) }, 201);
  console.log(JSON.stringify({ check: 'ordering', pass: true }));
} finally {
  await dispose();
}
